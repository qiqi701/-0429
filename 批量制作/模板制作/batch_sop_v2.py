#!/usr/bin/env python3
"""
按最终 SOP 批量制作小说滚屏视频。

规则：
1. 从 素材库/小说库 扫描本地已入库小说。
2. 先按正文识别章节标题并拆出片段：行首「第N章/第一章…」、含「第1章 整本」的合并本行，以及
   独立行的 01、02、03、整行「分章10」或 1、2…（与 utils_text / novelChapters 一致，无全文字数门槛）。
3. 每本先取**源分节**前 N 章（N 见 config.CHAPTER_LIMIT_PER_NOVEL，默认 50，勿过小以免「第二章之后」无法入队），再按时长拆/合。
4. 预处理后的文本保存到 素材库/已处理。
5. 文本滚动改为“整张文字图滚动”，结尾不再依赖空白行撑时长。
6. 预计视频时长在约 40 秒～5 分钟之间（下限见 config.MIN_VIDEO_DURATION_SEC，可由环境变量 NOVEL_VIDEO_MIN_DURATION_SEC 调整）。
7. 同一批次里，不同小说尽量使用不同背景图；同一本小说的拆分视频保持同一背景图。
8. 输出视频命名为：序号_小说名_章节号_日期.mp4
9. 先输出到临时文件，校验通过后再替换正式成片，避免坏片污染输出目录。
"""
import argparse
import json
import os
import random
import re
import subprocess
import sys
import time
import importlib.util
import shutil
from pathlib import Path
from datetime import datetime
from typing import Optional
from PIL import Image, ImageDraw, ImageFont
from config import (
    BAN_FIRST,
    BG_DIR,
    BGM_DIR,
    CHAPTER_LIMIT_PER_NOVEL,
    DELAY_SEC,
    END_FRAME_DIR,
    ENDING_VIDEO,
    END_HOLD_SEC,
    FFMPEG_MAX_RETRIES,
    FFMPEG_RETRY_DELAY,
    FONT_PATH,
    FONT_SIZE,
    INDENT_SPACES,
    LINE_SPACING,
    MAX_VIDEO_DURATION_SEC,
    MIN_VIDEO_DURATION_SEC,
    NOVEL_DIR,
    OUTPUT_DIR,
    OUTPUT_WIDTH,
    ROLLING_WIDTH,
    OVERLAY_IMAGE,
    PROCESSED_DIR,
    REJECTED_DIR,
    ROLLING_WRAP_SAFETY_PX,
    SHADOW_FILL,
    SHADOW_OFFSET,
    SPEED,
    TEXT_BOTTOM,
    TEXT_FILL,
    TEXT_IMAGE_BG,
    TEXT_LEFT,
    TEXT_TOP,
    TOP_LAYER_DIR,
    TRAILING_BLANK_LINES,
    X_OFFSET,
)
from utils_text import get_novel_info, sanitize_filename, split_text_into_chapters

VISIBLE_HEIGHT = TEXT_BOTTOM - TEXT_TOP
ROLLING_X = max(0, (OUTPUT_WIDTH - ROLLING_WIDTH) // 2)
# None：首句垂直位置沿用 VISIBLE_HEIGHT/2；有值：正文图内 padding_top（像素）
FIRST_LINE_PADDING_TOP = None
OFFLINE_PREPROCESS_SCRIPT = Path(__file__).resolve().parents[2] / "文字预处理_pro.py"


def apply_runtime_layout(args):
    """将 CLI 布局参数应用到模块级常量，并刷新派生量（须在调用 make_video 之前执行）。"""
    global TEXT_TOP, TEXT_BOTTOM, ROLLING_WIDTH, SPEED, FONT_SIZE, LINE_SPACING, DELAY_SEC
    global VISIBLE_HEIGHT, ROLLING_X, FIRST_LINE_PADDING_TOP

    if getattr(args, "text_top", None) is not None:
        TEXT_TOP = max(0, int(args.text_top))
    if getattr(args, "text_bottom", None) is not None:
        TEXT_BOTTOM = max(0, int(args.text_bottom))
    if getattr(args, "rolling_width", None) is not None:
        ROLLING_WIDTH = max(100, min(int(args.rolling_width), OUTPUT_WIDTH))
    if getattr(args, "speed", None) is not None:
        SPEED = float(args.speed)
        if SPEED <= 0:
            raise SystemExit("错误: --speed 必须大于 0")
    if getattr(args, "font_size", None) is not None:
        FONT_SIZE = max(8, int(args.font_size))
    if getattr(args, "line_spacing", None) is not None:
        LINE_SPACING = max(0, int(args.line_spacing))
    if getattr(args, "delay_sec", None) is not None:
        DELAY_SEC = max(0.0, float(args.delay_sec))

    if TEXT_BOTTOM <= TEXT_TOP:
        raise SystemExit(f"错误: 布局无效，要求 text_bottom({TEXT_BOTTOM}) > text_top({TEXT_TOP})")

    VISIBLE_HEIGHT = TEXT_BOTTOM - TEXT_TOP
    ROLLING_X = max(0, (OUTPUT_WIDTH - ROLLING_WIDTH) // 2)

    if getattr(args, "first_line_y", None) is not None:
        fl = int(args.first_line_y)
        if fl <= TEXT_TOP or fl >= TEXT_BOTTOM:
            raise SystemExit(
                f"错误: --first-line-y({fl}) 须严格介于 text_top({TEXT_TOP}) 与 text_bottom({TEXT_BOTTOM}) 之间",
            )
        raw_pad = fl - TEXT_TOP
        FIRST_LINE_PADDING_TOP = max(
            0,
            min(raw_pad, max(8, VISIBLE_HEIGHT - FONT_SIZE * 3)),
        )
    else:
        FIRST_LINE_PADDING_TOP = None

_OFFLINE_SPLIT_TEXT = None
STYLE_CATEGORIES = ("现代言情", "都市现代", "家庭斗争", "古代言情", "穿越系统")
STYLE_KEYWORDS = {
    "现代言情": ("现代言情", "现言", "现代", "甜宠", "豪门", "校园", "总裁", "婚恋"),
    "都市现代": ("都市现代", "都市", "都市生活", "现实", "职场", "逆袭", "神豪", "热血"),
    "家庭斗争": ("家庭斗争", "家庭", "婆媳", "婚姻", "虐渣", "家长里短"),
    "古代言情": ("古代言情", "古言", "古代", "宫斗", "宅斗", "侯门", "权谋", "王妃", "将军"),
    "穿越系统": ("穿越系统", "穿越", "系统", "快穿", "重生"),
}


def resolve_command_path(name: str) -> str:
    preferred = Path("/opt/homebrew/bin") / name
    if preferred.exists():
        return str(preferred)
    return shutil.which(name) or name


FFMPEG_BIN = resolve_command_path("ffmpeg")
FFPROBE_BIN = resolve_command_path("ffprobe")


def load_font():
    return ImageFont.truetype(str(FONT_PATH), FONT_SIZE)


def rolling_wrap_budget_px():
    """与 auto_fit_px 中 wrap_w 一致：折行可用的最大 Pillow 横向测宽；须与前端 effectiveRollingWrapWidthPx 常量对齐"""
    return max(1, int(ROLLING_WIDTH) - int(SHADOW_OFFSET[0]) - int(ROLLING_WRAP_SAFETY_PX))


def _text_line_fill_width_px(draw: ImageDraw.ImageDraw, font, line: str) -> int:
    if not line:
        return 0
    bbox = draw.textbbox((0, 0), line, font=font)
    return max(0, bbox[2] - bbox[0])


def clamp_line_to_roll_strip(draw: ImageDraw.ImageDraw, font, line: str) -> str:
    """
    Pillow textbbox 与抗锯齿实测差 1～2px，阴影再往右偏移；条带画布只有 ROLLING_WIDTH 像素宽，
    从行尾删字直至不超 rolling_wrap_budget，避免 PNG 右缘被硬生生裁竖线。
    """
    if not line.strip():
        return line
    limit = rolling_wrap_budget_px()
    trimmed = line
    while trimmed and _text_line_fill_width_px(draw, font, trimmed) > limit:
        trimmed = trimmed[:-1]
    return trimmed or line[:1]


def load_offline_splitter():
    global _OFFLINE_SPLIT_TEXT
    if _OFFLINE_SPLIT_TEXT:
        return _OFFLINE_SPLIT_TEXT
    if not OFFLINE_PREPROCESS_SCRIPT.exists():
        return None
    spec = importlib.util.spec_from_file_location("offline_preprocess_pro", OFFLINE_PREPROCESS_SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if not hasattr(module, "split_text"):
        return None
    _OFFLINE_SPLIT_TEXT = module.split_text
    return _OFFLINE_SPLIT_TEXT


def offline_preprocess_text(raw_lines):
    splitter = load_offline_splitter()
    if splitter:
        source_text = "\n".join(line for line in raw_lines if line and line.strip())
        return splitter(source_text)

    normalized_lines = [normalize_punctuation(line) for line in raw_lines if line and line.strip()]
    return smart_split_text(normalized_lines)


def normalize_punctuation(text):
    text = text.replace("\u3010", "").replace("\u3011", "")
    text = text.replace("...", "……")
    lines = []
    for line in text.split("\n"):
        lines.append(line.strip())
    return "\n".join(lines)


def apply_punctuation_rules(lines):
    result = []
    for line in lines:
        if not line.strip():
            continue
        while line and line[0] in BAN_FIRST:
            if result:
                result[-1] += line[0]
                line = line[1:]
            else:
                break
        if line.strip():
            result.append(line)
    return result


def auto_fit_px(sent):
    """
    按与前端「滚动条宽度 contentWidth → ROLLING_WIDTH」一致的像素宽度折行，
    用 Pillow textbbox 测宽，替换固定 FIRST_LINE_CHARS/MID_LINE_CHARS。
    - 段落首行前会拼 INDENT_SPACES，此处首行行宽预留缩进占位。
    - 后续行铺满可用宽度。
    - 可用宽度小于 ROLLING_WIDTH：留出字阴影偏移与少量抗锯齿裕量，避免成片 crop 裁掉末字。
    """
    sent = sent.strip()
    if not sent:
        return []

    # 与 rolling_wrap_budget_px / 前端 effectiveRollingWrapWidthPx 保持一致
    wrap_w = rolling_wrap_budget_px()

    font = load_font()
    dummy = Image.new("RGBA", (max(OUTPUT_WIDTH, ROLLING_WIDTH) * 2, 48), TEXT_IMAGE_BG)
    draw = ImageDraw.Draw(dummy)

    def px_width(t):
        if not t:
            return 0
        bbox = draw.textbbox((0, 0), t, font=font)
        return max(0, bbox[2] - bbox[0])

    chunks = []
    rest = sent
    first_physical = True
    while rest:
        if first_physical:

            def first_fits(end_idx):
                return px_width(INDENT_SPACES + rest[:end_idx]) <= wrap_w

            if first_fits(len(rest)):
                chunks.append(rest)
                break
            low, high = 1, len(rest)
            best = 1
            while low <= high:
                mid = (low + high) // 2
                if first_fits(mid):
                    best = mid
                    low = mid + 1
                else:
                    high = mid - 1
        else:
            if px_width(rest) <= wrap_w:
                chunks.append(rest)
                break
            low, high = 1, len(rest)
            best = 1
            while low <= high:
                mid = (low + high) // 2
                if px_width(rest[:mid]) <= wrap_w:
                    best = mid
                    low = mid + 1
                else:
                    high = mid - 1

        if best < 1:
            best = 1
        chunks.append(rest[:best])
        rest = rest[best:]
        first_physical = False

    return apply_punctuation_rules(chunks)


def smart_split_text(text_lines):
    result = []
    for para in text_lines:
        if not para.strip():
            continue
        para = normalize_punctuation(para)
        parts = auto_fit_px(para)
        if parts:
            stripped = parts[0].lstrip(" ")
            leading_spaces = len(parts[0]) - len(stripped)
            if leading_spaces > 0:
                first_line = "\u3000" * leading_spaces + stripped
            else:
                first_line = parts[0]
            result.append(INDENT_SPACES + first_line)
            for part in parts[1:]:
                part_stripped = part.lstrip(" ")
                part_leading = len(part) - len(part_stripped)
                if part_leading > 0:
                    result.append("\u3000" * part_leading + part_stripped)
                else:
                    result.append(part)
            result.append("")

    while result and result[-1] == "":
        result.pop()

    result.extend([""] * TRAILING_BLANK_LINES)
    return result


def _split_processed_file_lines_into_paragraph_blocks(lines):
    """已处理 txt：空行分段，与 smart_split 落盘时的段落边界一致。"""
    blocks = []
    cur = []
    for line in lines:
        if not line.strip():
            if cur:
                blocks.append(cur)
                cur = []
        else:
            cur.append(line)
    if cur:
        blocks.append(cur)
    return blocks


def _merge_processed_paragraph_block_to_raw_text(block):
    """把磁盘上的一段折行合并成 smart_split_text 输入用的单行段落（还原首行缩进与续行全角占位）。"""
    if not block:
        return ""
    first = block[0]
    indent = INDENT_SPACES
    if first.startswith(indent):
        body_first = first[len(indent) :]
    else:
        body_first = first.lstrip(" \t")
    parts = [body_first]
    for line in block[1:]:
        t = line
        while t and t[0] == "\u3000":
            t = t[1:]
        parts.append(t)
    return "".join(parts)


def rewrap_loaded_processed_lines_for_current_layout(lines):
    """
    render_only：磁盘折行可能基于旧 ROLLING_WIDTH 或不同预处理版本；在 apply_runtime_layout 之后调用，
    用当前 FONT_SIZE / rolling_wrap_budget_px 再跑 smart_split_text，避免 render_text_image 里
    clamp_line_to_roll_strip 从行尾删字。
    """
    blocks = _split_processed_file_lines_into_paragraph_blocks(lines)
    if not blocks:
        return lines
    raw_paras = [p for p in (_merge_processed_paragraph_block_to_raw_text(b) for b in blocks) if p and p.strip()]
    if not raw_paras:
        return lines
    out = smart_split_text(raw_paras)
    if len(out) < 3:
        return lines
    return out


def calculate_video_duration(text_lines):
    layout = build_text_layout(text_lines)
    scroll_plan = build_scroll_plan(layout)
    return scroll_plan["duration"]


def calculate_raw_lines_duration(raw_lines):
    processed_lines = offline_preprocess_text(raw_lines)
    return calculate_video_duration(processed_lines)


def get_last_content_line_index(text_lines):
    for index in range(len(text_lines) - 1, -1, -1):
        if text_lines[index].strip():
            return index
    return 0


def get_last_paragraph_range(text_lines):
    if not text_lines:
        return 0, 0
    end = get_last_content_line_index(text_lines)
    start = end
    while start > 0 and text_lines[start - 1].strip():
        start -= 1
    return start, end


def calculate_stop_y(text_lines):
    layout = build_text_layout(text_lines)
    scroll_plan = build_scroll_plan(layout)
    return scroll_plan["stop_source_y"]


def calculate_start_y():
    return 0


def build_scroll_plan(layout):
    window_center_y = VISIBLE_HEIGHT / 2
    start_source_y = max(0, layout["first_content_y"] - window_center_y)
    max_source_y = max(0, layout["total_height"] - VISIBLE_HEIGHT)
    stop_source_y = min(max_source_y, max(0, layout["last_paragraph_center_y"] - window_center_y))
    scroll_distance = max(0, stop_source_y - start_source_y)
    scroll_duration = scroll_distance / SPEED
    return {
        "start_source_y": start_source_y,
        "stop_source_y": stop_source_y,
        "scroll_distance": scroll_distance,
        "scroll_duration": scroll_duration,
        "duration": DELAY_SEC + scroll_duration,
    }


def build_text_layout(text_lines):
    if not text_lines:
        font = load_font()
        return {
            "font": font,
            "line_positions": [],
            "line_bottoms": [],
            "total_height": 1,
            "first_content_y": 0,
            "last_paragraph_center_y": 0,
        }

    font = load_font()
    dummy = Image.new("RGBA", (OUTPUT_WIDTH, 10), TEXT_IMAGE_BG)
    draw = ImageDraw.Draw(dummy)

    line_positions = []
    line_bottoms = []
    padding_top = (
        float(FIRST_LINE_PADDING_TOP)
        if FIRST_LINE_PADDING_TOP is not None
        else VISIBLE_HEIGHT / 2
    )
    padding_bottom = VISIBLE_HEIGHT / 2
    y = padding_top
    max_bottom = 0

    for line in text_lines:
        line_positions.append(y)
        if line.strip():
            bbox = draw.textbbox((0, 0), line, font=font)
            text_height = bbox[3] - bbox[1]
        else:
            text_height = FONT_SIZE
        bottom = y + text_height
        line_bottoms.append(bottom)
        max_bottom = max(max_bottom, bottom)
        y = bottom + LINE_SPACING

    total_height = max(1, max_bottom + padding_bottom)
    first_content_index = 0
    for index, line in enumerate(text_lines):
        if line.strip():
            first_content_index = index
            break
    para_start, para_end = get_last_paragraph_range(text_lines)
    first_content_y = line_positions[first_content_index] if line_positions else 0
    para_top = line_positions[para_start] if para_start < len(line_positions) else 0
    para_bottom = line_bottoms[para_end] if para_end < len(line_bottoms) else 0
    last_paragraph_center_y = (para_top + para_bottom) / 2

    return {
        "font": font,
        "line_positions": line_positions,
        "line_bottoms": line_bottoms,
        "total_height": total_height,
        "first_content_y": first_content_y,
        "last_paragraph_center_y": last_paragraph_center_y,
    }


def render_text_image(text_lines, output_path):
    """文字图仅含滚屏横条像素宽 ROLLING_WIDTH，与 FFmpeg 裁切区一一对齐，避免 720px 全幅再裁左边产生的末字裁切漂移。"""
    layout = build_text_layout(text_lines)
    font = layout["font"]
    gauge = Image.new("RGBA", (max(int(ROLLING_WIDTH), 8), 8), TEXT_IMAGE_BG)
    gauge_draw = ImageDraw.Draw(gauge)
    image_height = int(layout["total_height"] + 4)
    strip_w = max(8, int(ROLLING_WIDTH))
    image = Image.new("RGBA", (strip_w, image_height), TEXT_IMAGE_BG)
    draw = ImageDraw.Draw(image)
    left_x = 0

    for index, line in enumerate(text_lines):
        if not line.strip():
            continue
        safe_line = clamp_line_to_roll_strip(gauge_draw, font, line)
        y = layout["line_positions"][index]
        x = left_x
        draw.text((x + SHADOW_OFFSET[0], y + SHADOW_OFFSET[1]), safe_line, font=font, fill=SHADOW_FILL)
        draw.text((x, y), safe_line, font=font, fill=TEXT_FILL)

    image.save(output_path)
    return layout


def save_processed_text(info, chapter_no, processed_lines, output_dir):
    today = datetime.now().strftime("%Y-%m-%d")
    dated_output_dir = output_dir / today
    dated_output_dir.mkdir(parents=True, exist_ok=True)
    seq_str = info["序号"].zfill(3)
    novel_safe = sanitize_filename(info["小说名"])
    processed_name = f"{seq_str}_{novel_safe}_{chapter_no:02d}_{today}.txt"
    processed_path = dated_output_dir / processed_name

    with open(processed_path, "w", encoding="utf-8") as f:
        f.write("\n".join(processed_lines))

    return processed_path


def _is_path_under_dir(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _skip_novel_path(path: Path) -> bool:
    """与前端 walkFiles 一致：排除备份目录。"""
    return "_qimao_full_batch_bak" in path.parts


def iter_novel_library_txt_files():
    """递归扫描小说库内 .txt（与 BFF findLocalNovelMatch 一致，非仅根目录）。"""
    for p in sorted(NOVEL_DIR.rglob("*.txt")):
        if not p.is_file() or _skip_novel_path(p):
            continue
        yield p


def novel_txt_paths_for_seq(seq: str) -> list:
    """返回该序号下所有正文文件（已 resolve）。"""
    out = []
    for p in iter_novel_library_txt_files():
        info = get_novel_info(p.name)
        if info and info["序号"] == seq:
            out.append(p.resolve())
    return out


def coalesce_source_file_str(args) -> Optional[str]:
    """命令行 --source-file 与 BFF 注入的环境变量 NOVEL_VIDEO_SOURCE_FILE 二选一。"""
    v = getattr(args, "source_file", None)
    if v is not None and str(v).strip():
        return str(v).strip()
    ev = os.environ.get("NOVEL_VIDEO_SOURCE_FILE")
    if ev and str(ev).strip():
        return str(ev).strip()
    return None


def infer_only_source_when_unique_seq(seq_filter, explicit: Optional[Path]) -> Optional[Path]:
    """
    未解析到正文路径时：若 --seq 仅一个序号且小说库内该序号只有 1 本，则隐式选定；
    若有多本，则用环境变量 NOVEL_VIDEO_SOURCE_BASENAME 与 BFF 选中的文件名对齐（前台只认一本）。
    """
    if explicit is not None:
        return explicit
    if not seq_filter or len(seq_filter) != 1:
        return None
    seq = next(iter(seq_filter))
    cands = novel_txt_paths_for_seq(seq)
    if len(cands) <= 1:
        return cands[0] if cands else None
    bn = (os.environ.get("NOVEL_VIDEO_SOURCE_BASENAME") or "").strip()
    if bn:
        hit = [p for p in cands if p.name == bn]
        if len(hit) == 1:
            return hit[0]
        if len(hit) > 1:
            print(
                json.dumps(
                    {
                        "error": (
                            f"序号为 {seq} 的小说库中存在多份同名正文「{bn}」，请整理目录或使用 --source-file 指定唯一 .txt 的绝对路径。"
                        ),
                    },
                    ensure_ascii=False,
                ),
            )
            sys.exit(2)
    print(
        json.dumps(
            {
                "error": (
                    f"小说库内共有 {len(cands)} 本序号为 {seq} 的正文（.txt），"
                    "未能确定要选哪一本。请从「新建制作」重新创建任务（BFF 会传入正文路径），"
                    "或使用 --source-file / 环境变量 NOVEL_VIDEO_SOURCE_FILE 指定绝对路径。"
                ),
            },
            ensure_ascii=False,
        ),
    )
    sys.exit(2)


def collect_source_chapters(only_source_path=None):
    """only_source_path: 仅扫描该正文文件（解决同序号多本书时 --seq 误扫全部的问题）。"""
    groups = {}
    if only_source_path is not None:
        only_source_path = Path(only_source_path).expanduser().resolve()
        if not only_source_path.is_file():
            print(f"⚠️ --source-file 不是可读文件: {only_source_path}", file=sys.stderr)
            return groups
        if not _is_path_under_dir(only_source_path, NOVEL_DIR):
            print(f"⚠️ --source-file 须位于小说库目录下: {NOVEL_DIR}", file=sys.stderr)
            return groups
        file_iter = [only_source_path]
    else:
        file_iter = list(iter_novel_library_txt_files())

    for filepath in file_iter:
        info = get_novel_info(filepath.name)
        if not info:
            print(f"⚠️ 跳过无法解析的文件: {filepath.name}")
            continue

        chapters = split_text_into_chapters(filepath, allow_fallback_first_chapter=True)
        if not chapters:
            print(f"⚠️ 跳过未识别到正文的文件: {filepath.name}")
            continue

        key = (info["序号"], info["小说名"])
        groups[key] = {
            "info": {"序号": key[0], "小说名": key[1], "素材风格": infer_novel_style(filepath)},
            "chapters": chapters[:CHAPTER_LIMIT_PER_NOVEL],
        }
    return groups


def split_oversized_unit(unit):
    duration = calculate_raw_lines_duration(unit["raw_lines"])
    if duration <= MAX_VIDEO_DURATION_SEC:
        unit["estimated_duration"] = duration
        return [unit]

    chunks = []
    current_lines = []
    for paragraph in unit["raw_lines"]:
        candidate_lines = current_lines + [paragraph]
        candidate_duration = calculate_raw_lines_duration(candidate_lines)
        if current_lines and candidate_duration > MAX_VIDEO_DURATION_SEC:
            chunks.append(current_lines)
            current_lines = [paragraph]
        else:
            current_lines = candidate_lines

    if current_lines:
        chunks.append(current_lines)

    result = []
    total_parts = len(chunks)
    for index, chunk_lines in enumerate(chunks, 1):
        result.append({
            "info": unit["info"],
            "raw_lines": chunk_lines,
            "source_chapters": list(unit["source_chapters"]),
            "source_titles": list(unit["source_titles"]),
            "split_part": index,
            "split_total": total_parts,
            "estimated_duration": calculate_raw_lines_duration(chunk_lines),
        })
    return result


def merge_short_units(units):
    merged = []
    index = 0
    while index < len(units):
        current = {
            "info": units[index]["info"],
            "raw_lines": list(units[index]["raw_lines"]),
            "source_chapters": list(units[index]["source_chapters"]),
            "source_titles": list(units[index]["source_titles"]),
        }
        duration = calculate_raw_lines_duration(current["raw_lines"])

        while duration < MIN_VIDEO_DURATION_SEC and index + 1 < len(units):
            index += 1
            current["raw_lines"].extend(units[index]["raw_lines"])
            current["source_chapters"].extend(units[index]["source_chapters"])
            current["source_titles"].extend(units[index]["source_titles"])
            duration = calculate_raw_lines_duration(current["raw_lines"])

        current["estimated_duration"] = duration
        merged.append(current)
        index += 1

    if len(merged) >= 2 and merged[-1]["estimated_duration"] < MIN_VIDEO_DURATION_SEC:
        combined_lines = merged[-2]["raw_lines"] + merged[-1]["raw_lines"]
        combined_duration = calculate_raw_lines_duration(combined_lines)
        if combined_duration <= MAX_VIDEO_DURATION_SEC:
            merged[-2]["raw_lines"] = combined_lines
            merged[-2]["source_chapters"].extend(merged[-1]["source_chapters"])
            merged[-2]["source_titles"].extend(merged[-1]["source_titles"])
            merged[-2]["estimated_duration"] = combined_duration
            merged.pop()

    return merged


def build_video_tasks_for_novel(info, chapters):
    source_units = []
    for chapter in chapters:
        source_units.append({
            "info": info,
            "raw_lines": chapter["raw_lines"],
            "source_chapters": [chapter["chapter_no"]],
            "source_titles": [chapter["chapter_title"]],
        })

    split_units = []
    for unit in source_units:
        split_units.extend(split_oversized_unit(unit))

    merged_units = merge_short_units(split_units)

    tasks = []
    for task_no, unit in enumerate(merged_units, 1):
        chapter_marks = []
        for chapter_no in unit["source_chapters"]:
            mark = f"{chapter_no:02d}"
            if mark not in chapter_marks:
                chapter_marks.append(mark)
        source_range = "+".join(chapter_marks)
        tasks.append({
            "info": info,
            "chapter_no": task_no,
            "chapter_title": " / ".join(dict.fromkeys(unit["source_titles"])),
            "raw_lines": unit["raw_lines"],
            "source_name": f"{info['序号']}_{info['小说名']}_任务{task_no:02d}_源{source_range}",
            "estimated_duration": unit["estimated_duration"],
        })
    return tasks


def collect_video_tasks(seq_filter=None, only_source_path=None):
    source_groups = collect_source_chapters(only_source_path=only_source_path)
    selected = []
    for key in sorted(source_groups.keys()):
        info = source_groups[key]["info"]
        if seq_filter and info["序号"] not in seq_filter:
            continue
        chapters = source_groups[key]["chapters"]
        selected.extend(build_video_tasks_for_novel(info, chapters))
    return selected


def parse_seq_filter(seq_args):
    if not seq_args:
        return None

    seq_filter = set()
    for value in seq_args:
        for item in str(value).split(","):
            item = item.strip()
            if not item:
                continue
            seq_filter.add(item.zfill(3))
    return seq_filter or None


def resolve_optional_source_file(raw):
    """CLI --source-file：限定只处理小说库内单文件；非法则 JSON 报错退出。"""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    p = Path(s).expanduser().resolve()
    if not p.is_file():
        print(json.dumps({"error": f"--source-file 不是可读文件: {p}"}, ensure_ascii=False))
        sys.exit(2)
    if p.suffix.lower() != ".txt":
        print(json.dumps({"error": "--source-file 须为 .txt 文件"}, ensure_ascii=False))
        sys.exit(2)
    if not _is_path_under_dir(p, NOVEL_DIR):
        print(json.dumps({"error": f"--source-file 须位于小说库目录下: {NOVEL_DIR}"}, ensure_ascii=False))
        sys.exit(2)
    return p


def assert_source_matches_seq(only_source, seq_filter):
    if only_source is None or not seq_filter:
        return
    finfo = get_novel_info(only_source.name)
    if not finfo:
        print(json.dumps({"error": f"无法从文件名解析小说信息: {only_source.name}"}, ensure_ascii=False))
        sys.exit(2)
    if finfo["序号"] not in seq_filter:
        print(
            json.dumps(
                {"error": f"--source-file 对应序号 {finfo['序号']} 与 --seq 不一致"},
                ensure_ascii=False,
            ),
        )
        sys.exit(2)


def is_valid_audio(filepath):
    try:
        result = subprocess.run(
            ["file", "-b", str(filepath)],
            capture_output=True,
            text=True,
            timeout=5,
        )
        output = result.stdout.lower()
        return "mpeg" in output or "audio" in output or "flac" in output
    except Exception:
        return False


def is_valid_mp4(filepath):
    result = subprocess.run(
        [FFPROBE_BIN, "-v", "error", "-show_format", "-show_streams", str(filepath)],
        capture_output=True,
        text=True,
    )
    return result.returncode == 0


def summarize_ffmpeg_error(stderr: str, max_lines: int = 12, fallback_chars: int = 500) -> str:
    if not stderr:
        return "未知错误"
    lines = [line.rstrip() for line in stderr.splitlines() if line.strip()]
    if not lines:
        return stderr[:fallback_chars]
    return "\n".join(lines[-max_lines:])


def probe_media_profile(filepath):
    result = subprocess.run(
        [
            FFPROBE_BIN,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height,r_frame_rate,sample_rate",
            "-of",
            "json",
            str(filepath),
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        return None
    try:
        payload = json.loads(result.stdout or "{}")
    except json.JSONDecodeError:
        return None
    streams = payload.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not video:
        return None
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fps = video.get("r_frame_rate") or "25"
    if fps == "0/0":
        fps = "25"
    sample_rate = (audio or {}).get("sample_rate") or "44100"
    return {
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
        "fps": fps,
        "sample_rate": str(sample_rate),
    }


def get_bg():
    bgs = collect_asset_files(BG_DIR, {".png", ".jpg", ".jpeg", ".webp"})
    if not bgs:
        return None
    return random.choice(bgs)


def get_all_bgs():
    return collect_asset_files(BG_DIR, {".png", ".jpg", ".jpeg", ".webp"})


def collect_asset_files(root, exts):
    if not root.exists():
        return []
    return sorted(
        file
        for file in root.rglob("*")
        if file.is_file() and file.suffix.lower() in exts
    )


AUDIO_ASSET_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac"}


def get_asset_category(filepath: Path, root: Path) -> str:
    try:
        rel = filepath.resolve().relative_to(root.resolve())
    except ValueError:
        return "其他"
    if len(rel.parts) > 1:
        return rel.parts[0]
    return "其他"


def match_style_category(text: str) -> Optional[str]:
    raw = (text or "").strip()
    if not raw:
        return None
    raw_normalized = re.sub(r"\s+", "", raw)
    tokens = [token for token in re.split(r"[，,、/|；;\s]+", raw) if token]
    normalized_tokens = [re.sub(r"\s+", "", token) for token in tokens]

    for candidate in (raw_normalized, *normalized_tokens):
        if candidate in STYLE_CATEGORIES:
            return candidate

    for category, keywords in STYLE_KEYWORDS.items():
        if any(keyword in raw_normalized for keyword in keywords):
            return category
        if any(any(keyword in token for keyword in keywords) for token in normalized_tokens):
            return category
    return None


def infer_novel_style(filepath: Path) -> Optional[str]:
    try:
        rel = filepath.resolve().relative_to(NOVEL_DIR.resolve())
        if len(rel.parts) > 1:
            matched = match_style_category(rel.parts[0])
            if matched:
                return matched
    except ValueError:
        pass

    with open(filepath, "r", encoding="utf-8", errors="ignore") as f:
        for index, line in enumerate(f):
            if index >= 20:
                break
            stripped = line.strip()
            if not stripped:
                continue
            for prefix in ("分类：", "分类:", "标签：", "标签:"):
                if stripped.startswith(prefix):
                    matched = match_style_category(stripped.split(prefix, 1)[1])
                    if matched:
                        return matched
    return match_style_category(filepath.stem)


def choose_novel_assets(available_assets, asset_root: Path, preferred_category: Optional[str], count: int, used_global=None):
    if not available_assets or count <= 0:
        return []
    used_global = used_global if used_global is not None else set()
    chosen = []
    chosen_set = set()
    if preferred_category:
        ordered_assets = [
            asset for asset in available_assets
            if get_asset_category(asset, asset_root) == preferred_category
        ]
    else:
        ordered_assets = list(available_assets)
    if not ordered_assets:
        return []

    for _ in range(count):
        candidate = next(
            (asset for asset in ordered_assets if asset not in chosen_set and asset not in used_global),
            None,
        )
        if candidate is None:
            candidate = next((asset for asset in ordered_assets if asset not in chosen_set), None)
        if candidate is None:
            candidate = next((asset for asset in ordered_assets if asset not in used_global), None)
        if candidate is None:
            candidate = ordered_assets[0]
        chosen.append(candidate)
        chosen_set.add(candidate)
        used_global.add(candidate)
    return chosen


def validate_style_asset_coverage(tasks, bg_map, bgm_map, *, has_fixed_bg=False, has_fixed_bgm=False):
    issues = []
    seen = set()
    for task in tasks:
        info = task["info"]
        novel_key = (info["序号"], info["小说名"])
        if novel_key in seen:
            continue
        seen.add(novel_key)
        preferred_category = info.get("素材风格")
        if not preferred_category:
            continue
        selected_bg = True if has_fixed_bg else bg_map.get(novel_key)
        selected_bgms = [True] if has_fixed_bgm else (bgm_map.get(novel_key) or [])
        if not selected_bg:
            issues.append(f"{info['序号']}_{info['小说名']} 缺少「{preferred_category}」分类背景图")
        if len(selected_bgms) == 0:
            issues.append(f"{info['序号']}_{info['小说名']} 缺少「{preferred_category}」分类 BGM")
    if issues:
        raise RuntimeError("；".join(issues))


def build_batch_bg_map(tasks, available_assets=None):
    return build_batch_asset_map(
        tasks,
        available_assets if available_assets is not None else get_all_bgs(),
        BG_DIR,
        use_style_preference=True,
    )


def build_batch_asset_map(tasks, available_assets, asset_root: Path, use_style_preference: bool = False):
    novel_keys = []
    novel_infos = {}
    for task in tasks:
        key = (task["info"]["序号"], task["info"]["小说名"])
        if key not in novel_keys:
            novel_keys.append(key)
            novel_infos[key] = task["info"]

    if not available_assets:
        return {}

    shuffled_assets = available_assets[:]
    random.shuffle(shuffled_assets)

    asset_map = {}
    used_global = set()
    for novel_key in novel_keys:
        preferred_category = novel_infos[novel_key].get("素材风格") if use_style_preference else None
        chosen = choose_novel_assets(shuffled_assets, asset_root, preferred_category, 1, used_global=used_global)
        asset_map[novel_key] = chosen[0] if chosen else None
    return asset_map


def build_batch_bgm_map(tasks, available_assets):
    novel_keys = []
    novel_infos = {}
    task_count_by_novel = {}
    for task in tasks:
        key = (task["info"]["序号"], task["info"]["小说名"])
        if key not in novel_keys:
            novel_keys.append(key)
            novel_infos[key] = task["info"]
        task_count_by_novel[key] = task_count_by_novel.get(key, 0) + 1

    if not available_assets:
        return {}

    shuffled_assets = available_assets[:]
    random.shuffle(shuffled_assets)
    used_global = set()
    bgm_map = {}
    for novel_key in novel_keys:
        preferred_category = novel_infos[novel_key].get("素材风格")
        desired_count = min(task_count_by_novel.get(novel_key, 1), len(shuffled_assets))
        bgm_map[novel_key] = choose_novel_assets(
            shuffled_assets,
            BGM_DIR,
            preferred_category,
            desired_count,
            used_global=used_global,
        )
    return bgm_map


def build_novel_task_order_map(tasks):
    order_map = {}
    seen_counts = {}
    for task in tasks:
        novel_key = (task["info"]["序号"], task["info"]["小说名"])
        seen_counts[novel_key] = seen_counts.get(novel_key, 0) + 1
        order_map[(novel_key, task["chapter_no"])] = seen_counts[novel_key] - 1
    return order_map


def get_all_overlay_images():
    return collect_asset_files(TOP_LAYER_DIR, {".png", ".jpg", ".jpeg", ".webp"})


def get_all_ending_videos():
    return collect_asset_files(END_FRAME_DIR, {".mp4", ".mov", ".m4v"})


def get_all_bgms():
    return [
        bgm_file
        for bgm_file in collect_asset_files(BGM_DIR, AUDIO_ASSET_EXTS)
        if is_valid_audio(bgm_file)
    ]


def get_random_bgm(candidates=None):
    bgm_candidates = candidates if candidates is not None else get_all_bgms()
    if not bgm_candidates:
        return None
    return random.choice(bgm_candidates)


def preflight_render_assets(background_image=None, bgm_file=None):
    background_candidates = [background_image] if background_image else get_all_bgs()
    bgm_candidates = [bgm_file] if bgm_file else get_all_bgms()

    issues = []
    if not background_candidates:
        issues.append(f"背景图随机池为空：{BG_DIR} 下没有可用图片素材")
    if not bgm_candidates:
        issues.append(f"BGM 随机池为空：{BGM_DIR} 下没有可用音频素材（支持递归扫描子文件夹）")

    if issues:
        raise RuntimeError("；".join(issues))

    return {
        "background_candidates": background_candidates,
        "bgm_candidates": bgm_candidates,
    }


def resolve_optional_asset(path_value: Optional[str], default_path: Path, disable_flag: bool):
    if disable_flag:
        return None
    if path_value:
        resolved = Path(path_value).expanduser().resolve()
        if not resolved.exists():
            raise FileNotFoundError(f"素材不存在: {resolved}")
        return resolved
    return default_path if default_path.exists() else None


def resolve_required_asset(path_value: Optional[str], label: str):
    if not path_value:
        return None
    resolved = Path(path_value).expanduser().resolve()
    if not resolved.exists():
        raise FileNotFoundError(f"{label}不存在: {resolved}")
    return resolved


def resolve_bgm_file_for_task(bgm_path_value: Optional[str]) -> Optional[Path]:
    if not bgm_path_value:
        return None
    resolved = Path(bgm_path_value).expanduser().resolve()
    if not resolved.is_file():
        raise FileNotFoundError(f"背景音乐不存在: {resolved}")
    if not _is_path_under_dir(resolved, BGM_DIR):
        raise FileNotFoundError("背景音乐必须位于「素材库/背景音乐」目录内")
    if not is_valid_audio(resolved):
        raise ValueError("所选背景音乐文件不是可识别的音频格式")
    return resolved


def make_video(bg_image, bgm, text_lines, output_path, overlay_image=None, ending_video=None):
    if len(text_lines) < 3:
        return False, "文本行数不足"

    text_image = Path(f"/tmp/batch_text_{random.randint(1000, 9999)}.png")
    render_temp = Path(str(output_path) + ".render.mp4")
    paused_temp = Path(str(output_path) + ".pause.mp4")
    final_temp = Path(str(output_path) + ".final.mp4")
    try:
        layout = render_text_image(text_lines, text_image)
        scroll_plan = build_scroll_plan(layout)
        duration = scroll_plan["duration"]
        start_source_y = scroll_plan["start_source_y"]
        stop_source_y = scroll_plan["stop_source_y"]
        crop_y = (
            f"if(lt(t\\,{DELAY_SEC})\\,"
            f"{start_source_y:.2f}\\,"
            f"min({stop_source_y:.2f}\\,{start_source_y:.2f}+(t-{DELAY_SEC})*{SPEED}))"
        )

        cmd = [
            FFMPEG_BIN, "-y",
            "-loop", "1", "-i", str(bg_image),
            "-stream_loop", "-1", "-i", str(bgm),
            "-loop", "1", "-i", str(text_image),
        ]
        text_input_index = 2
        if overlay_image:
            cmd.extend(["-loop", "1", "-i", str(overlay_image)])

        filter_parts = [
            f"[{text_input_index}:v]crop=w={ROLLING_WIDTH}:h={VISIBLE_HEIGHT}:x=0:y={crop_y}[textwin]",
            f"[0:v][textwin]overlay=x={ROLLING_X}:y={TEXT_TOP}:format=auto[withtext]",
        ]
        output_label = "[withtext]"
        if overlay_image:
            overlay_input_index = text_input_index + 1
            filter_parts.append(f"[withtext][{overlay_input_index}:v]overlay=x=0:y=0[outv]")
            output_label = "[outv]"

        cmd.extend([
            "-t", str(duration),
            "-filter_complex", ";".join(filter_parts),
            "-map", output_label,
            "-map", "1:a",
            "-c:v", "libx264", "-preset", "medium", "-crf", "22",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k",
            "-movflags", "+faststart",
            str(render_temp),
        ])

        for attempt in range(1, FFMPEG_MAX_RETRIES + 1):
            print(f"    渲染尝试 {attempt}/{FFMPEG_MAX_RETRIES}...")
            result = subprocess.run(cmd, capture_output=True, text=True)
            if result.returncode == 0:
                break
            if attempt < FFMPEG_MAX_RETRIES:
                print(f"    失败，等待 {FFMPEG_RETRY_DELAY} 秒后重试...")
                time.sleep(FFMPEG_RETRY_DELAY)
            else:
                err = summarize_ffmpeg_error(result.stderr)
                print(f"    FFmpeg错误: {err}")
                return False, f"主渲染失败: {err}"

        if not render_temp.exists() or not is_valid_mp4(render_temp):
            return False, "主视频渲染后文件无效"

        cmd_tpad = [
            FFMPEG_BIN, "-y",
            "-i", str(render_temp),
            "-vf", f"tpad=stop_mode=clone:stop_duration={END_HOLD_SEC}",
            "-c:a", "copy",
            str(paused_temp),
        ]
        result2 = subprocess.run(cmd_tpad, capture_output=True, text=True)
        if result2.returncode != 0 or not paused_temp.exists() or not is_valid_mp4(paused_temp):
            return False, f"结尾停顿失败: {summarize_ffmpeg_error(result2.stderr)}"

        if ending_video and ending_video.exists():
            paused_profile = probe_media_profile(paused_temp)
            if not paused_profile or paused_profile["width"] <= 0 or paused_profile["height"] <= 0:
                return False, "尾帧拼接失败: 无法探测主视频参数"
            concat_filter = ";".join([
                (
                    f"[0:v]scale={paused_profile['width']}:{paused_profile['height']}:flags=lanczos,"
                    f"fps={paused_profile['fps']},setsar=1,format=yuv420p[v0]"
                ),
                (
                    f"[1:v]scale={paused_profile['width']}:{paused_profile['height']}:flags=lanczos,"
                    f"fps={paused_profile['fps']},setsar=1,format=yuv420p[v1]"
                ),
                (
                    f"[0:a]aresample={paused_profile['sample_rate']},"
                    f"aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[a0]"
                ),
                (
                    f"[1:a]aresample={paused_profile['sample_rate']},"
                    f"aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[a1]"
                ),
                "[v0][a0][v1][a1]concat=n=2:v=1:a=1[outv][outa]",
            ])
            cmd_concat = [
                FFMPEG_BIN, "-y",
                "-i", str(paused_temp),
                "-i", str(ending_video),
                "-filter_complex", concat_filter,
                "-map", "[outv]", "-map", "[outa]",
                "-c:v", "libx264", "-c:a", "aac", "-preset", "medium", "-crf", "22",
                "-pix_fmt", "yuv420p",
                str(final_temp),
            ]
            result3 = subprocess.run(cmd_concat, capture_output=True, text=True)
            if result3.returncode != 0 or not final_temp.exists() or not is_valid_mp4(final_temp):
                return False, f"尾帧拼接失败: {summarize_ffmpeg_error(result3.stderr)}"
            os.replace(final_temp, output_path)
        else:
            os.replace(paused_temp, output_path)

        if not is_valid_mp4(output_path):
            return False, "最终输出文件无效"

        return True, "成功"
    finally:
        if text_image.exists():
            text_image.unlink()
        for temp_path in (render_temp, paused_temp, final_temp):
            if temp_path.exists():
                temp_path.unlink()


def _glob_preprocessed_for_task_files(seq_str: str, novel_safe: str, task_no: int) -> list:
    """
    匹配 素材库/已处理 下「序号_小说名(净化)_任务号_日期.txt」。
    若因文件名/解析差异导致严匹配找不到，回退为「序号_任意段_任务号_*.txt」，
    同序号多本时用小说名在 stem 中做包含过滤，再不行则取 mtime 最新（对应刚跑完预处理的那份）。
    """
    def _valid_processed_files(pattern: str) -> list:
        return [
            p for p in PROCESSED_DIR.rglob(pattern)
            if p.is_file() and "不合格" not in p.parts
        ]

    exact = f"{seq_str}_{novel_safe}_{task_no:02d}_*.txt"
    cands = _valid_processed_files(exact)
    if cands:
        return cands
    loose = _valid_processed_files(f"{seq_str}_*_{task_no:02d}_*.txt")
    if not loose:
        return []
    if len(loose) == 1:
        return loose
    novel_compact = (novel_safe or "").replace("_", "").replace(" ", "")
    if novel_compact:
        narrowed = [p for p in loose if novel_compact in p.stem.replace("_", "")]
        if len(narrowed) == 1:
            return narrowed
        if narrowed:
            loose = narrowed
    return [max(loose, key=lambda p: p.stat().st_mtime)]


def find_latest_processed_txt(info, task_no: int):
    """从已处理目录加载某成片任务号对应的最新预处理文本行（仅合格落盘于 PROCESSED_DIR 的可选复用）。"""
    seq_str = info["序号"].zfill(3)
    novel_safe = sanitize_filename(info["小说名"])
    candidates = _glob_preprocessed_for_task_files(seq_str, novel_safe, task_no)
    if not candidates:
        return None
    latest = max(candidates, key=lambda p: p.stat().st_mtime)
    return latest.read_text(encoding="utf-8").split("\n")


def preprocess_chapter_item(chapter_item):
    """阶段 1：仅做正文预处理与落盘（合格 → 素材库/已处理，不合格 → 素材库/已处理/不合格）。"""
    info = chapter_item["info"]
    chapter_no = chapter_item["chapter_no"]

    processed_lines = offline_preprocess_text(chapter_item["raw_lines"])
    duration = calculate_video_duration(processed_lines)
    rejected_reason = None
    if duration < MIN_VIDEO_DURATION_SEC:
        rejected_reason = f"预计时长过短（{duration:.1f}秒）"
    elif duration > MAX_VIDEO_DURATION_SEC:
        rejected_reason = f"预计时长过长（{duration:.1f}秒）"

    target_dir = REJECTED_DIR if rejected_reason else PROCESSED_DIR
    processed_path = save_processed_text(info, chapter_no, processed_lines, target_dir)
    print(f"  📝 已保存预处理文本: {processed_path.name}")
    print(f"  ⏱️ 预计时长: {duration:.1f}秒")

    if rejected_reason:
        return {
            "success": False,
            "info": info,
            "chapter_no": chapter_no,
            "processed_path": processed_path,
            "processed_lines": None,
            "msg": rejected_reason,
        }

    return {
        "success": True,
        "info": info,
        "chapter_no": chapter_no,
        "processed_path": processed_path,
        "processed_lines": processed_lines,
        "duration": duration,
        "msg": "预处理合格",
    }


def render_chapter_item(
    chapter_item,
    processed_lines,
    bg,
    bgm,
    overlay_image=None,
    ending_video=None,
    processed_record=None,
):
    """阶段 2：在预处理合格文本基础上渲染成片。processed_record 为阶段 1 已写入的预处理文件路径（可选，仅用于回传）。"""
    info = chapter_item["info"]
    chapter_no = chapter_item["chapter_no"]

    if not bg or not bgm:
        missing_parts = []
        if not bg:
            missing_parts.append("背景图")
        if not bgm:
            missing_parts.append("BGM")
        return {
            "success": False,
            "info": info,
            "chapter_no": chapter_no,
            "msg": f"缺少素材: {'、'.join(missing_parts)}（背景图={bg or 'None'}, BGM={bgm or 'None'}）",
        }

    today = datetime.now().strftime("%Y-%m-%d")
    seq_str = info["序号"].zfill(3)
    novel_safe = sanitize_filename(info["小说名"])
    output_name = f"{seq_str}_{novel_safe}_{chapter_no:02d}_{today}.mp4"
    output_path = OUTPUT_DIR / today / output_name
    output_path.parent.mkdir(parents=True, exist_ok=True)

    proc_path = processed_record
    if proc_path is None:
        cands = _glob_preprocessed_for_task_files(seq_str, novel_safe, chapter_no)
        proc_path = max(cands, key=lambda p: p.stat().st_mtime) if cands else None

    print("  🎬 开始制作视频...")
    success, msg = make_video(bg, bgm, processed_lines, output_path, overlay_image=overlay_image, ending_video=ending_video)

    return {
        "success": success,
        "info": info,
        "chapter_no": chapter_no,
        "chapter_title": chapter_item["chapter_title"],
        "output": output_path,
        "processed": proc_path,
        "bg": bg.name if bg else "",
        "bgm": bgm.name if bgm else "",
        "msg": msg,
    }


def process_chapter(chapter_item, bg=None, bgm=None, overlay_image=None, ending_video=None):
    """兼容：先预处理再渲染（单机全流程）。"""
    prep = preprocess_chapter_item(chapter_item)
    if not prep["success"]:
        return {
            "success": False,
            "info": prep["info"],
            "chapter_no": prep["chapter_no"],
            "processed": prep["processed_path"],
            "msg": prep["msg"],
        }
    bg = bg or get_bg()
    bgm = bgm or get_random_bgm()
    return render_chapter_item(
        chapter_item,
        prep["processed_lines"],
        bg,
        bgm,
        overlay_image=overlay_image,
        ending_video=ending_video,
        processed_record=prep["processed_path"],
    )


def main():
    ap = argparse.ArgumentParser(description="按 SOP 批量制作小说滚屏视频")
    ap.add_argument(
        "--only-chapter",
        type=int,
        metavar="N",
        help="仅渲染第 N 个成片任务（与输出文件名 _01_/_02_ 中的任务号一致，如 1 只出 01）",
    )
    ap.add_argument(
        "--seq",
        action="append",
        default=[],
        help="仅渲染指定小说序号，可重复或逗号分隔，如 --seq 001 或 --seq 001,002",
    )
    ap.add_argument(
        "--background-image",
        help="指定本次任务使用的背景图路径；未指定时按小说随机分配背景图",
    )
    ap.add_argument(
        "--overlay-image",
        help="指定本次任务使用的顶层图路径；未指定时按小说随机分配顶层图",
    )
    ap.add_argument(
        "--ending-video",
        help="指定本次任务使用的尾帧视频路径；未指定时按小说随机分配尾帧视频",
    )
    ap.add_argument(
        "--bgm-file",
        help="指定本次任务使用的背景音乐文件路径；须位于「素材库/背景音乐」下；未指定时从该目录随机选一首",
    )
    ap.add_argument(
        "--no-overlay",
        action="store_true",
        help="禁用顶层图叠加",
    )
    ap.add_argument(
        "--no-ending",
        action="store_true",
        help="禁用尾帧拼接",
    )
    ap.add_argument(
        "--text-top",
        type=int,
        default=None,
        help="正文可视区上沿 Y（像素）：从下往上滚时最高到此，线外不叠正文；对应前端蓝线",
    )
    ap.add_argument(
        "--first-line-y",
        type=int,
        default=None,
        help="首句在画面上的 Y（像素），须介于 text-top 与 text-bottom；对应前端绿线",
    )
    ap.add_argument(
        "--text-bottom",
        type=int,
        default=None,
        help="滚动可视区域下沿 Y（像素），一般取画布高度减底部留白",
    )
    ap.add_argument(
        "--rolling-width",
        type=int,
        default=None,
        help="正文滚屏裁剪宽度（像素），对应前端「内容区域宽度」",
    )
    ap.add_argument(
        "--speed",
        type=float,
        default=None,
        help="滚屏速度（与 config.SPEED 同单位，数值越大滚动越快）",
    )
    ap.add_argument(
        "--font-size",
        type=int,
        default=None,
        help="正文字号（像素）",
    )
    ap.add_argument(
        "--line-spacing",
        type=int,
        default=None,
        help="行间距（像素）",
    )
    ap.add_argument(
        "--delay-sec",
        type=float,
        default=None,
        help="片头静止时长（秒）",
    )
    ap.add_argument(
        "--list-tasks-json",
        action="store_true",
        help="仅输出该 seq 下成片任务号列表（chapter_no 即任务 01/02…），不渲染",
    )
    ap.add_argument(
        "--source-file",
        default=None,
        help="仅处理小说库内该 .txt（绝对路径），避免同序号多本书被一并扫描",
    )
    ap.add_argument(
        "--preprocess-only",
        action="store_true",
        help="仅预处理并落盘（合格→已处理，不合格→已处理/不合格），不渲染；供 BFF 在入队渲染前统一执行",
    )
    ap.add_argument(
        "--render-only",
        action="store_true",
        help="仅渲染：从 素材库/已处理 读取对应任务号的预处理文本；须先对同一批任务跑过 preprocess-only",
    )
    args = ap.parse_args()

    if args.list_tasks_json:
        seq_filter = parse_seq_filter(args.seq)
        if not seq_filter:
            print(json.dumps({"error": "需要 --seq"}, ensure_ascii=False))
            sys.exit(2)
        if len(seq_filter) != 1:
            print(
                json.dumps(
                    {"error": "list-tasks-json 仅支持单个小说序号，请只传一个 --seq"},
                    ensure_ascii=False,
                ),
            )
            sys.exit(2)
        only_source = infer_only_source_when_unique_seq(
            seq_filter,
            resolve_optional_source_file(coalesce_source_file_str(args)),
        )
        assert_source_matches_seq(only_source, seq_filter)
        target = collect_video_tasks(seq_filter=seq_filter, only_source_path=only_source)
        print(json.dumps({"taskNos": [t["chapter_no"] for t in target]}, ensure_ascii=False))
        sys.exit(0)

    if args.preprocess_only:
        if args.render_only:
            print(
                json.dumps({"error": "不能同时使用 --preprocess-only 与 --render-only"}, ensure_ascii=False),
                file=sys.stderr,
            )
            sys.exit(2)
        OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
        REJECTED_DIR.mkdir(parents=True, exist_ok=True)
        seq_filter = parse_seq_filter(args.seq)
        if not seq_filter:
            print(json.dumps({"error": "需要 --seq"}, ensure_ascii=False))
            sys.exit(2)
        only_source = infer_only_source_when_unique_seq(
            seq_filter,
            resolve_optional_source_file(coalesce_source_file_str(args)),
        )
        assert_source_matches_seq(only_source, seq_filter)
        target_chapters = collect_video_tasks(seq_filter=seq_filter, only_source_path=only_source)
        if args.only_chapter is not None:
            target_chapters = [t for t in target_chapters if t["chapter_no"] == args.only_chapter]
        if not target_chapters:
            print(json.dumps({"error": "没有可预处理的任务"}, ensure_ascii=False))
            sys.exit(2)
        print("=" * 60)
        print(f"📝 仅预处理模式 | 每本书仅取前 {CHAPTER_LIMIT_PER_NOVEL} 章参与成片管线")
        print("=" * 60)
        results = []
        for index, chapter_item in enumerate(target_chapters, 1):
            print(f"\n[预处理 {index}/{len(target_chapters)}] {chapter_item['source_name']}")
            prep = preprocess_chapter_item(chapter_item)
            results.append({
                "chapter_no": chapter_item["chapter_no"],
                "success": prep["success"],
                "processed": str(prep.get("processed_path") or ""),
                "msg": prep.get("msg", ""),
            })
            if not prep["success"]:
                print(f"  ❌ {prep['msg']}")
            else:
                print("  ✅ 预处理合格")
        any_success = any(r["success"] for r in results)
        print(json.dumps({
            "ok": all(r["success"] for r in results),
            "any_success": any_success,
            "results": results,
        }, ensure_ascii=False))
        # 至少一章成功时退出 0，便于 Node 入队子渲染；全失败时退出 1
        sys.exit(0 if any_success else 1)

    apply_runtime_layout(args)

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    REJECTED_DIR.mkdir(parents=True, exist_ok=True)

    background_image = resolve_required_asset(args.background_image, "背景图")
    overlay_image = resolve_optional_asset(args.overlay_image, OVERLAY_IMAGE, args.no_overlay)
    ending_video = resolve_optional_asset(args.ending_video, ENDING_VIDEO, args.no_ending)
    bgm_file = resolve_bgm_file_for_task(args.bgm_file)

    seq_filter = parse_seq_filter(args.seq)
    only_source = infer_only_source_when_unique_seq(
        seq_filter,
        resolve_optional_source_file(coalesce_source_file_str(args)),
    )
    assert_source_matches_seq(only_source, seq_filter)
    target_chapters = collect_video_tasks(seq_filter=seq_filter, only_source_path=only_source)
    if args.only_chapter is not None:
        target_chapters = [t for t in target_chapters if t["chapter_no"] == args.only_chapter]

    if not target_chapters:
        print("❌ 没有匹配的章节任务（请检查 --seq 是否与 素材库/小说库 文件名序号一致）", file=sys.stderr)
        sys.exit(2)

    try:
        preflight_assets = preflight_render_assets(background_image=background_image, bgm_file=bgm_file)
    except RuntimeError as exc:
        print(f"❌ 渲染前素材预检失败: {exc}", file=sys.stderr)
        sys.exit(2)
    random_background_candidates = None if background_image else preflight_assets["background_candidates"]
    random_bgm_candidates = None if bgm_file else preflight_assets["bgm_candidates"]

    print("=" * 60)
    print("🎬 按 SOP 批量制作小说视频（最终版）")
    print("=" * 60)
    print(f"📚 原始小说数: {sum(1 for _ in iter_novel_library_txt_files())}")
    if seq_filter:
        print(f"🔧 仅渲染小说序号: {', '.join(sorted(seq_filter))}")
    if args.only_chapter is not None:
        print(f"🔧 仅渲染任务号: {args.only_chapter:02d}")
    if background_image:
        print(f"🖼️ 背景图: {background_image}")
    else:
        print("🖼️ 背景图: 按小说随机分配")
    if args.no_overlay:
        print("🖼️ 顶层图: 已禁用")
    elif args.overlay_image and overlay_image:
        print(f"🖼️ 顶层图: {overlay_image}")
    else:
        print("🖼️ 顶层图: 按小说随机分配")
    if args.no_ending:
        print("🎞️ 尾帧视频: 已禁用")
    elif args.ending_video and ending_video:
        print(f"🎞️ 尾帧视频: {ending_video}")
    else:
        print("🎞️ 尾帧视频: 按小说随机分配")
    if bgm_file:
        print(f"🎵 背景音乐: {bgm_file}")
    else:
        print("🎵 背景音乐: 从 BGM 库随机")
    if random_background_candidates is not None:
        print(f"🔎 素材预检: 背景图随机池 {len(random_background_candidates)} 张")
    if random_bgm_candidates is not None:
        print(f"🔎 素材预检: BGM 随机池 {len(random_bgm_candidates)} 首")
    print(f"✅ 待处理章节数: {len(target_chapters)}")
    print(f"📌 规则: 每本小说先取前 {CHAPTER_LIMIT_PER_NOVEL} 章，再按时长自动拆分/合并")
    print(f"📌 时长保护: {MIN_VIDEO_DURATION_SEC}秒 - {MAX_VIDEO_DURATION_SEC}秒")

    success_count = 0
    fail_count = 0
    novel_bg_map = {} if background_image else build_batch_bg_map(target_chapters, random_background_candidates)
    novel_bgm_map = {} if bgm_file else build_batch_bgm_map(target_chapters, random_bgm_candidates)
    novel_task_order_map = build_novel_task_order_map(target_chapters)
    if not background_image or not bgm_file:
        validate_style_asset_coverage(
            target_chapters,
            novel_bg_map if not background_image else {},
            novel_bgm_map if not bgm_file else {},
            has_fixed_bg=background_image is not None,
            has_fixed_bgm=bgm_file is not None,
        )
    novel_overlay_map = (
        {}
        if args.no_overlay or args.overlay_image
        else build_batch_asset_map(target_chapters, get_all_overlay_images(), TOP_LAYER_DIR, use_style_preference=False)
    )
    novel_ending_map = (
        {}
        if args.no_ending or args.ending_video
        else build_batch_asset_map(target_chapters, get_all_ending_videos(), END_FRAME_DIR, use_style_preference=False)
    )

    def run_render_loop(items, lines_getter, label_prefix: str):
        nonlocal success_count, fail_count
        for index, chapter_item in enumerate(items, 1):
            info = chapter_item["info"]
            novel_key = (info["序号"], info["小说名"])
            bg = background_image or novel_bg_map.get(novel_key)
            selected_overlay = None if args.no_overlay else (overlay_image if args.overlay_image else novel_overlay_map.get(novel_key))
            selected_ending = None if args.no_ending else (ending_video if args.ending_video else novel_ending_map.get(novel_key))
            print(f"\n[{label_prefix} {index}/{len(items)}] {chapter_item['source_name']}")
            got = lines_getter(chapter_item)
            if got is None:
                print("  ❌ 失败: 未找到合格预处理文本，请先运行 --preprocess-only")
                fail_count += 1
                continue
            processed_lines, proc_path = got
            if bgm_file is not None:
                bgm = bgm_file
            else:
                bgm_choices = novel_bgm_map.get(novel_key) or []
                bgm_index = novel_task_order_map.get((novel_key, chapter_item["chapter_no"]), 0) % len(bgm_choices) if bgm_choices else 0
                bgm = bgm_choices[bgm_index] if bgm_choices else None
            result = render_chapter_item(
                chapter_item,
                processed_lines,
                bg,
                bgm,
                overlay_image=selected_overlay,
                ending_video=selected_ending,
                processed_record=proc_path,
            )
            if result and result["success"]:
                size = os.path.getsize(result["output"]) / 1024 / 1024
                print("  ✅ 成功!")
                print(f"     输出: {result['output'].name}")
                if result.get("processed"):
                    print(f"     预处理: {Path(result['processed']).name}")
                print(f"     大小: {size:.1f}MB")
                print(f"     背景: {result['bg']}")
                print(f"     音乐: {result['bgm']}")
                success_count += 1
            else:
                msg = result["msg"] if result else "未知错误"
                print(f"  ❌ 失败: {msg}")
                fail_count += 1

    if args.render_only:
        print(f"\n━━ 仅渲染模式：使用 素材库/已处理 中已存在的预处理结果（正文范围仍限于前 {CHAPTER_LIMIT_PER_NOVEL} 章衍生的任务） ━━")

        def getter_render_only(chapter_item):
            info = chapter_item["info"]
            chapter_no = chapter_item["chapter_no"]
            lines = find_latest_processed_txt(info, chapter_no)
            if not lines:
                return None
            lines = rewrap_loaded_processed_lines_for_current_layout(lines)
            seq_str = info["序号"].zfill(3)
            novel_safe = sanitize_filename(info["小说名"])
            cands = _glob_preprocessed_for_task_files(seq_str, novel_safe, chapter_no)
            proc_path = max(cands, key=lambda p: p.stat().st_mtime) if cands else None
            return (lines, proc_path)

        run_render_loop(target_chapters, getter_render_only, "渲染")
    else:
        print(f"\n━━ 阶段 1/2：文本预处理（每本书仅取正文前 {CHAPTER_LIMIT_PER_NOVEL} 章，再按时长拆/合成片任务） ━━")
        preps = []
        for index, chapter_item in enumerate(target_chapters, 1):
            print(f"\n[预处理 {index}/{len(target_chapters)}] {chapter_item['source_name']}")
            preps.append(preprocess_chapter_item(chapter_item))

        print(f"\n━━ 阶段 2/2：视频渲染 ━━")

        for index, chapter_item in enumerate(target_chapters, 1):
            info = chapter_item["info"]
            novel_key = (info["序号"], info["小说名"])
            bg = background_image or novel_bg_map.get(novel_key)
            selected_overlay = None if args.no_overlay else (overlay_image if args.overlay_image else novel_overlay_map.get(novel_key))
            selected_ending = None if args.no_ending else (ending_video if args.ending_video else novel_ending_map.get(novel_key))
            print(f"\n[渲染 {index}/{len(target_chapters)}] {chapter_item['source_name']}")
            prep = preps[index - 1]
            if not prep["success"]:
                print(f"  ⏭️ 跳过渲染: {prep['msg']}")
                fail_count += 1
                continue
            if bgm_file is not None:
                bgm = bgm_file
            else:
                bgm_choices = novel_bgm_map.get(novel_key) or []
                bgm_index = novel_task_order_map.get((novel_key, chapter_item["chapter_no"]), 0) % len(bgm_choices) if bgm_choices else 0
                bgm = bgm_choices[bgm_index] if bgm_choices else None
            result = render_chapter_item(
                chapter_item,
                prep["processed_lines"],
                bg,
                bgm,
                overlay_image=selected_overlay,
                ending_video=selected_ending,
                processed_record=prep["processed_path"],
            )
            if result and result["success"]:
                size = os.path.getsize(result["output"]) / 1024 / 1024
                print("  ✅ 成功!")
                print(f"     输出: {result['output'].name}")
                if result.get("processed"):
                    print(f"     预处理: {Path(result['processed']).name}")
                print(f"     大小: {size:.1f}MB")
                print(f"     背景: {result['bg']}")
                print(f"     音乐: {result['bgm']}")
                success_count += 1
            else:
                msg = result["msg"] if result else "未知错误"
                print(f"  ❌ 失败: {msg}")
                fail_count += 1

    print(f"\n{'=' * 60}")
    print(f"🎉 完成! 成功: {success_count}, 失败: {fail_count}")
    print(f"📁 预处理目录: {PROCESSED_DIR}")
    print(f"📁 输出目录: {OUTPUT_DIR}")
    print("=" * 60)
    if fail_count:
        sys.exit(1)


if __name__ == "__main__":
    main()
