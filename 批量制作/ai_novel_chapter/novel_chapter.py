#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI 小说自动切章：OpenAI 兼容 API（DeepSeek / 通义 / OpenAI 等）
长文本分块、异常重试、合并续段、输出带【标题】的 txt。

使用：
  1）同目录配置 .env（从 .env.example 复制，填写 OPENAI_API_KEY 等）
  2）将「小说原文.txt」放在本目录，或加参数 -i -o
  3）执行（任选）：
     ./run.sh
     或  python3 novel_chapter.py
     或  python3 novel_chapter.py -i 源.txt -o 输出.txt
"""

from __future__ import annotations

import argparse
import math
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import urlparse
from typing import List, Optional, Tuple

from openai import OpenAI

# 同目录 .env（勿提交到 Git）→ 可覆盖以下占位
try:
    from dotenv import load_dotenv

    # 同目录 .env 优先于当前 shell 里过期的环境变量
    load_dotenv(Path(__file__).resolve().parent / ".env", override=True)
except ImportError:
    pass

# ====================== 配置区（密钥请用 .env 或环境变量，勿写进仓库）======================
# 环境变量：OPENAI_API_KEY / AI_NOVEL_API_KEY
# 环境变量：OPENAI_BASE_URL / AI_NOVEL_BASE_URL（通义/灵码 示例见 .env.example）
# 环境变量：OPENAI_MODEL
API_KEY = (os.environ.get("OPENAI_API_KEY") or os.environ.get("AI_NOVEL_API_KEY") or "").strip() or "你的API_KEY"
BASE_URL = (
    os.environ.get("OPENAI_BASE_URL")
    or os.environ.get("AI_NOVEL_BASE_URL")
    or os.environ.get("DASHSCOPE_COMPAT_BASE")
    or ""
).strip() or "https://coding.dashscope.aliyuncs.com/v1"
MODEL = (os.environ.get("OPENAI_MODEL") or os.environ.get("AI_NOVEL_MODEL") or "qwen-turbo").strip()

INPUT_FILE = "小说原文.txt"
OUTPUT_FILE = "分章节小说.txt"

# 单次调用最大输入字符（含提示词留余量；可按模型调大/调小）
MAX_CHUNK_CHARS = 12_000
# 激进提速：尽量把单块放大到更高上限，减少远端请求轮次
MAX_CHUNK_CHARS_CAP = 18_000
TARGET_CHUNK_CHARS = 18_000
# 分块重叠，避免「章节标题」刚好落在切分缝上只出现一半
CHUNK_OVERLAP = 800
MIN_CHUNK_OVERLAP = 300
# API 重试
MAX_RETRIES = 5
RETRY_BASE_SEC = 5
# 模型生成上限（各平台上限不同，宜保守）
MAX_TOKENS = 8_000
TEMPERATURE = 0.1
MAX_PARALLEL_CHUNK_WORKERS = max(1, min(int(os.environ.get("AI_NOVEL_PARALLEL_WORKERS", "3") or "3"), 4))
# =================================================================

CONTINUATION_MARKER = "<<<续上一章>>>"
MIN_CHAPTER_CHARS = 1_000
MIN_CHAPTER_CHARS_HARD = 800
MAX_CHAPTER_CHARS = 3_000
MAX_CHAPTER_CHARS_HARD = 3_000
TARGET_CHAPTER_CHARS = 2_200
MIN_TOTAL_CHARS_FOR_MULTI_CHAPTER = 10_000


class ChapterValidationError(Exception):
    def __init__(self, issues: List[dict]):
        self.issues = issues
        detail = "；".join(str(item.get("message", "")).strip() for item in issues if item.get("message"))
        super().__init__("AI 切章结果未通过硬校验：" + detail)


def build_client() -> OpenAI:
    if not API_KEY or API_KEY == "你的API_KEY":
        raise SystemExit("请设置 OPENAI_API_KEY：在同目录创建 .env（参考 .env.example）或 export 环境变量，勿将密钥写进代码仓库。")
    kwargs: dict = {"api_key": API_KEY}
    if isinstance(BASE_URL, str) and BASE_URL.strip():
        kwargs["base_url"] = BASE_URL.strip()
    return OpenAI(**kwargs)


def describe_model_endpoint() -> str:
    base = (BASE_URL or "").strip()
    if not base:
        return f"{MODEL} @ default"
    parsed = urlparse(base)
    host = parsed.netloc or parsed.path or base
    return f"{MODEL} @ {host}"


def read_novel(path: str) -> str:
    for enc in ("utf-8", "utf-8-sig", "gbk", "gb18030"):
        try:
            with open(path, "r", encoding=enc) as f:
                return f.read()
        except UnicodeDecodeError:
            continue
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


def chunk_text(text: str, max_chars: int, overlap: int) -> List[Tuple[int, int, str]]:
    """
    按段落优先切分，返回 [(全局起始, 全局结束, 片段), ...]。
    """
    if max_chars < 1:
        raise ValueError("max_chars 须为正整数")
    overlap = min(max(0, overlap), max(0, max_chars - 1))
    if len(text) <= max_chars:
        return [(0, len(text), text)]

    chunks: List[Tuple[int, int, str]] = []
    start = 0
    n = len(text)
    while start < n:
        end = min(start + max_chars, n)
        if end < n:
            # 在片段末尾尽量落在换行，减少截断句中
            back = text.rfind("\n\n", start + max_chars // 2, end)
            if back == -1:
                back = text.rfind("\n", start + max_chars // 2, end)
            if back > start:
                end = back + 1
        piece = text[start:end]
        if not piece:
            break
        chunks.append((start, end, piece))
        if end >= n:
            break
        old = start
        # 下一块起点：保证相对上一块向前移动，避免 overlap 误配导致死循环
        start = max(old + 1, end - overlap)

    return chunks


def choose_chunk_plan(text_length: int) -> Tuple[int, int, int]:
    if text_length <= MAX_CHUNK_CHARS:
        return MAX_CHUNK_CHARS, CHUNK_OVERLAP, 1

    target_chunks = max(1, math.ceil(text_length / TARGET_CHUNK_CHARS))
    chunk_chars = min(MAX_CHUNK_CHARS_CAP, max(MAX_CHUNK_CHARS, math.ceil(text_length / target_chunks)))
    overlap = min(CHUNK_OVERLAP, max(MIN_CHUNK_OVERLAP, chunk_chars // 40))
    workers = min(MAX_PARALLEL_CHUNK_WORKERS, target_chunks)
    return chunk_chars, overlap, max(1, workers)


def _prompt_for_chunk(part_index: int, total_parts: int, text_block: str) -> str:
    cont_rule = ""
    if part_index > 0:
        cont_rule = f"""
11. 本段是全文第 {part_index + 1}/{total_parts} 段，**开头可能接着上一章的正文**。
   若开头没有出现新的章节标题行，而仍是上一章内容的延续，请在正文最前面**单独一行**输出：
   {CONTINUATION_MARKER}
   然后换行，直接写延续正文。此时**不要**用【】包标题。
12. 若本段中出现了新的「第X章/序章/楔子」等，则按规则 1~10 正常切章。
"""
    return f"""你是专业小说编辑。任务：把下面的小说文本**按章节精确切割**。

规则：
1. 优先识别文本里已经存在的显式分章标记，包括但不限于：
   - 第一章、第1章、第01章、第零章、序章、楔子、番外、终章、尾声
   - 独立一行的 01、02、03……、1、2、3……
   - 独立一行的【第一章】、【第1章】、分章01、分章1
   只要这些字样明显是在分章，而不是正文对白/引用/举例，就应视为章节边界。
2. 如果原文已经有明确分章标记，**必须优先沿用原文分章**，不要把多个原有章节合并成一个大章，也不要擅自改写原章节顺序。
3. 如果原文没有明确的数字章节标题，才允许你根据**剧情推进、场景切换、时间跳转、视角变化、冲突升级、情绪转折**来补切章节。
4. 语义补切时，单章理想字数区间为 **1000 到 3000 字**。少于 800 字时，若与前后章节能自然衔接，应优先合并；超过 3000 字时，应主动寻找下一个合理断点，避免变成大块整章。
5. 只有在原文天然很短、或章节边界非常明确时，才允许略短于 800 字；不要为了机械凑字数而破坏阅读节奏。
6. 明确禁止把一整本小说只包成【第1章】或【第1章 整本】。如果全文较长，必须积极寻找多个合理断点。
7. 语义补切时，每章结尾尽量落在以下位置之一：
   - 冲突刚升级
   - 关系刚反转
   - 关键秘密刚抛出
   - 情绪明显拉高或骤降
   - 下一步行动呼之欲出
   目标是让读者有继续往下看的动力，但**不能改写原文**，只能选择更合适的断点。
8. 不要在平铺直叙、信息未起伏的自然段中间硬切；也不要把同一场连续强冲突、连续对峙、连续追问拆得过碎，避免读感碎裂。
9. 每个章节独立成段，格式必须严格为：
【章节标题】
章节正文
（标题中优先写原文真实章名；若原文没有独立标题，统一补成【第N章】、【序章】、【番外】等，不要写成【分章1】、【第一节】这类混乱格式）
10. 不要删改原文、不要总结、不要润色、不要续写、不要加编辑说明/注释/点评，**只做切割与加【】标题行**。
11. 保持原文中的换行、称呼、标点和顺序，不要英文化，不要改人名，不要把 HTML 标签当成章节标题内容。
12. 如果你判断某一块只是上一章延续，不要为了“凑章节数”强行新开一章；但如果全文已经很长，仍要积极寻找合理断点，避免整本只有 1 章。
13. 输出前先自行检查：
   - 是否只切出了 1 章？如果是，需重新检查是否漏掉了合理断点。
   - 是否存在明显的 01 / 1 / 第一章 / 第1章 / 【第1章】等分章标记却没有切开？
   - 是否有章节明显少于 800 字且本可与相邻章节自然合并？
   - 是否有章节明显超过 3000 字且本可在合理冲突点断开？
   自检通过后再输出最终结果。
{cont_rule}
---
小说文本（第 {part_index + 1}/{total_parts} 段）：

{text_block}
"""


def call_chat(client: OpenAI, prompt: str) -> str:
    last_err: Optional[Exception] = None
    for attempt in range(MAX_RETRIES):
        try:
            r = client.chat.completions.create(
                model=MODEL,
                messages=[{"role": "user", "content": prompt}],
                temperature=TEMPERATURE,
                max_tokens=MAX_TOKENS,
            )
            content = (r.choices[0].message.content or "").strip()
            if not content:
                raise ValueError("模型返回空内容")
            return content
        except Exception as e:
            last_err = e
            wait = RETRY_BASE_SEC * (2**attempt)
            print(f"  [API] 第 {attempt + 1}/{MAX_RETRIES} 次失败：{e}，{wait}s 后重试…")
            time.sleep(wait)
    raise RuntimeError(f"API 在重试 {MAX_RETRIES} 次后仍失败：{last_err}")


def split_by_ai(
    client: OpenAI,
    text_block: str,
    part_index: int = 0,
    total_parts: int = 1,
) -> str:
    prompt = _prompt_for_chunk(part_index, total_parts, text_block)
    return call_chat(client, prompt)


def split_chunk_job(text_block: str, part_index: int, total_parts: int) -> Tuple[str, float]:
    started_at = time.time()
    client = build_client()
    out = split_by_ai(client, text_block, part_index=part_index, total_parts=total_parts)
    return out, time.time() - started_at


def merge_continuation_pieces(snippets: List[str]) -> str:
    """多段结果顺序拼接，并把 <<<续上一章>>> 接在上一整段输出末尾（延续上一章正文）。"""
    if not snippets:
        return ""
    out_parts: List[str] = [snippets[0].strip()]
    for nxt in snippets[1:]:
        nxt = nxt.strip()
        if nxt.startswith(CONTINUATION_MARKER):
            body = nxt[len(CONTINUATION_MARKER) :].lstrip("\n")
            if not out_parts:
                out_parts.append(body)
            else:
                trimmed_body = _trim_repeated_overlap(out_parts[-1], body)
                if trimmed_body:
                    out_parts[-1] = out_parts[-1].rstrip() + "\n" + trimmed_body
        else:
            out_parts.append(nxt)
    return "\n\n".join(p for p in out_parts if p).strip()


def _parse_chapter_blocks(text: str) -> List[Tuple[str, str]]:
    """解析全文中的 【标题】+ 正文 序列（允许多行正文）。"""
    text = text.strip()
    if text.startswith(CONTINUATION_MARKER):
        text = text[len(CONTINUATION_MARKER) :].lstrip("\n")
    if not text:
        return []
    # 在全文每个「【…】」起笔处切分
    parts = re.split(r"(?=【[^】]+】)", text)
    out: List[Tuple[str, str]] = []
    for piece in parts:
        piece = piece.strip()
        if not piece:
            continue
        m = re.match(r"^【([^】]+)】\s*", piece, re.DOTALL)
        if m:
            title = f"【{m.group(1)}】"
            body = piece[m.end() :]
            out.append((title, body))
        else:
            if out:
                t, b = out[-1]
                out[-1] = (t, b + "\n" + piece)
            else:
                out.append(("【引子】", piece))
    return out


def merge_duplicate_titles(sections: List[Tuple[str, str]]) -> List[Tuple[str, str]]:
    merged: List[Tuple[str, str]] = []
    for title, body in sections:
        if merged and merged[-1][0] == title:
            prev_b = merged[-1][1]
            merged[-1] = (title, (prev_b + "\n\n" + body).strip())
        else:
            merged.append((title, body.strip()))
    return merged


def _source_text_for_scan(text: str) -> str:
    s = str(text or "").replace("\r\n", "\n")
    s = re.sub(r"</p>\s*<p[^>]*>", "\n", s, flags=re.IGNORECASE)
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.IGNORECASE)
    s = re.sub(r"</div>\s*<div[^>]*>", "\n", s, flags=re.IGNORECASE)
    s = re.sub(r"<[^>]+>", "", s)
    return s


def _visible_char_count(text: str) -> int:
    s = _source_text_for_scan(text)
    s = re.sub(r"\s+", "", s)
    return len(s)


def _collect_explicit_chapter_markers(text: str) -> List[str]:
    plain = _source_text_for_scan(text)
    markers: List[str] = []
    for raw_line in plain.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if re.match(r"^【\s*第[一二三四五六七八九十百千万零两〇0-9０-９]+章[^】]*】$", line):
            markers.append(line)
            continue
        if re.match(r"^第[一二三四五六七八九十百千万零两〇0-9０-９]+章", line):
            markers.append(line)
            continue
        if re.match(r"^分章(?:0[1-9]|[1-9]\d{0,3})$", line):
            markers.append(line)
            continue
        if re.match(r"^0\d{1,3}$", line) and int(line) >= 1:
            markers.append(line)
            continue
    return markers


def _issue(code: str, message: str, **meta) -> dict:
    payload = {"code": code, "message": message}
    clean_meta = {k: v for k, v in meta.items() if v is not None}
    if clean_meta:
        payload["meta"] = clean_meta
    return payload


def _strip_front_matter(text: str) -> str:
    normalized = _source_text_for_scan(text).strip()
    if not normalized:
        return ""
    lines = normalized.splitlines()
    for idx, raw_line in enumerate(lines):
        line = raw_line.strip()
        if re.fullmatch(r"[=\-]{8,}", line):
            rest = "\n".join(lines[idx + 1 :]).strip()
            if rest:
                return rest
        if re.match(r"^第[一二三四五六七八九十百千万零两〇0-9０-９]+章", line):
            rest = "\n".join(lines[idx:]).strip()
            if rest:
                return rest
    return normalized


def _split_paragraph_units(text: str) -> List[str]:
    normalized = str(text or "").replace("\r\n", "\n").strip()
    if not normalized:
        return []
    paragraphs: List[str] = []
    current: List[str] = []
    for raw_line in normalized.split("\n"):
        line = raw_line.strip()
        if not line:
            if current:
                paragraphs.append("\n".join(current).strip())
                current = []
            continue
        current.append(line)
    if current:
        paragraphs.append("\n".join(current).strip())
    return [item for item in paragraphs if item]


def _split_sentence_units(text: str) -> List[str]:
    normalized = str(text or "").strip()
    if not normalized:
        return []
    parts = re.split(r"(?<=[。！？!?；;])", normalized)
    return [item.strip() for item in parts if item and item.strip()]


def _trim_repeated_overlap(previous_text: str, next_text: str) -> str:
    prev_units = _split_paragraph_units(previous_text)
    next_units = _split_paragraph_units(next_text)
    if prev_units and next_units:
        max_units = min(6, len(prev_units), len(next_units))
        for size in range(max_units, 0, -1):
            if prev_units[-size:] == next_units[:size]:
                trimmed = "\n\n".join(next_units[size:]).strip()
                return trimmed

    previous_plain = re.sub(r"\s+", "", str(previous_text or ""))
    next_plain = str(next_text or "").strip()
    if previous_plain and next_plain:
        compact_next = re.sub(r"\s+", "", next_plain)
        max_chars = min(len(previous_plain), len(compact_next), 180)
        for size in range(max_chars, 39, -1):
            if previous_plain.endswith(compact_next[:size]):
                cursor = 0
                kept = 0
                while cursor < len(next_plain) and kept < size:
                    if not next_plain[cursor].isspace():
                        kept += 1
                    cursor += 1
                return next_plain[cursor:].lstrip()
    return next_plain


def _hard_split_text(text: str, *, target: int = TARGET_CHAPTER_CHARS, hard_max: int = MAX_CHAPTER_CHARS_HARD) -> List[str]:
    normalized = str(text or "").strip()
    if not normalized:
        return []
    if _visible_char_count(normalized) <= hard_max:
        return [normalized]

    chunks: List[str] = []
    rest = normalized
    while rest:
        if _visible_char_count(rest) <= hard_max:
            chunks.append(rest.strip())
            break
        visible = 0
        candidate_cut = None
        forced_cut = None
        for idx, ch in enumerate(rest):
            if not ch.isspace():
                visible += 1
            if visible >= target and candidate_cut is None and ch in "\n。！？!?；;，,":
                candidate_cut = idx + 1
            if visible >= hard_max:
                forced_cut = idx + 1
                break
        cut = candidate_cut or forced_cut or len(rest)
        chunk = rest[:cut].strip()
        if not chunk:
            chunk = rest[:forced_cut or len(rest)].strip()
        chunks.append(chunk)
        rest = rest[cut:].lstrip()
    return [item for item in chunks if item]


def _pack_units_as_chapters(
    units: List[str],
    *,
    target: int = TARGET_CHAPTER_CHARS,
    hard_max: int = MAX_CHAPTER_CHARS_HARD,
) -> List[str]:
    chapters: List[str] = []
    current: List[str] = []
    current_len = 0

    def flush() -> None:
        nonlocal current, current_len
        chunk = "\n\n".join(item.strip() for item in current if item and item.strip()).strip()
        if chunk:
            chapters.append(chunk)
        current = []
        current_len = 0

    for raw_unit in units:
        unit = str(raw_unit or "").strip()
        if not unit:
            continue
        unit_len = _visible_char_count(unit)
        oversized_parts: List[str]
        if unit_len > hard_max:
            sentence_units = _split_sentence_units(unit)
            oversized_parts = _pack_units_as_chapters(sentence_units, target=target, hard_max=hard_max) if len(sentence_units) > 1 else _hard_split_text(unit, target=target, hard_max=hard_max)
        else:
            oversized_parts = [unit]

        for part in oversized_parts:
            part = part.strip()
            if not part:
                continue
            part_len = _visible_char_count(part)
            if current and current_len + part_len > hard_max:
                flush()
            current.append(part)
            current_len += part_len
            if current_len >= target:
                flush()

    if current:
        flush()

    if len(chapters) >= 2:
        last_len = _visible_char_count(chapters[-1])
        prev_len = _visible_char_count(chapters[-2])
        if last_len < MIN_CHAPTER_CHARS_HARD and prev_len + last_len <= hard_max:
            chapters[-2] = chapters[-2].rstrip() + "\n\n" + chapters[-1].lstrip()
            chapters.pop()

    return [item for item in chapters if item.strip()]


def rescue_chapter_output(source_text: str, output_text: str) -> str:
    sections = merge_duplicate_titles(_parse_chapter_blocks(output_text))
    units: List[str] = []

    for _, body in sections:
        units.extend(_split_paragraph_units(body))

    if not units:
        units = _split_paragraph_units(_strip_front_matter(source_text))

    chapters = _pack_units_as_chapters(units)
    if len(chapters) <= 1:
        fallback_text = "\n\n".join(units).strip() or _strip_front_matter(source_text)
        chapters = _pack_units_as_chapters(_split_sentence_units(fallback_text))
    if len(chapters) <= 1:
        fallback_text = "\n\n".join(units).strip() or _strip_front_matter(source_text)
        chapters = _hard_split_text(fallback_text)

    if not chapters:
        return ""

    lines: List[str] = []
    for idx, body in enumerate(chapters, start=1):
        lines.append(f"【第{idx}章】")
        lines.append(body.strip())
        lines.append("")
    return "\n".join(lines).strip() + "\n"


def validate_chapter_output(source_text: str, output_text: str) -> List[dict]:
    sections = merge_duplicate_titles(_parse_chapter_blocks(output_text))
    chapter_lengths = [_visible_char_count(body) for _, body in sections]
    total_chars = sum(chapter_lengths)
    explicit_markers = _collect_explicit_chapter_markers(source_text)
    errors: List[dict] = []

    if not sections:
        errors.append(
            _issue(
                "no_sections_parsed",
                "输出中未解析到任何章节",
            )
        )
        return errors

    if total_chars >= MIN_TOTAL_CHARS_FOR_MULTI_CHAPTER and len(sections) <= 1:
        errors.append(
            _issue(
                "section_count_too_low",
                f"全文约 {total_chars} 字，却只切出 {len(sections)} 章",
                totalChars=total_chars,
                sectionCount=len(sections),
                minTotalCharsForMultiChapter=MIN_TOTAL_CHARS_FOR_MULTI_CHAPTER,
            )
        )

    if len(explicit_markers) >= 2 and len(sections) < len(explicit_markers):
        errors.append(
            _issue(
                "explicit_markers_missed",
                f"原文已识别到 {len(explicit_markers)} 处分章标记，但输出只有 {len(sections)} 章",
                explicitMarkerCount=len(explicit_markers),
                sectionCount=len(sections),
                markerSamples=explicit_markers[:5],
            )
        )

    too_short = [n for n in chapter_lengths if n < MIN_CHAPTER_CHARS_HARD]
    if total_chars >= 3_000 and too_short:
        errors.append(
            _issue(
                "chapter_too_short_hard",
                f"存在 {len(too_short)} 章少于 {MIN_CHAPTER_CHARS_HARD} 字",
                count=len(too_short),
                threshold=MIN_CHAPTER_CHARS_HARD,
                lengths=too_short[:8],
            )
        )

    too_long = [n for n in chapter_lengths if n > MAX_CHAPTER_CHARS_HARD]
    if total_chars >= 6_000 and too_long:
        errors.append(
            _issue(
                "chapter_too_long",
                f"存在 {len(too_long)} 章超过 {MAX_CHAPTER_CHARS_HARD} 字",
                count=len(too_long),
                threshold=MAX_CHAPTER_CHARS_HARD,
                target=MAX_CHAPTER_CHARS,
                lengths=too_long[:8],
            )
        )

    bad_titles = [
        title
        for title, _ in sections
        if re.match(r"^【(?:分章\d+|第[一二三四五六七八九十百千万零两〇0-9０-９]+节)】$", title)
    ]
    if bad_titles:
        errors.append(
            _issue(
                "invalid_title_format",
                "输出标题格式不统一，应统一回写为【第N章】/【序章】/【番外】",
                titles=bad_titles[:5],
            )
        )

    return errors


def polish_output(text: str) -> str:
    sections = _parse_chapter_blocks(text)
    sections = merge_duplicate_titles(sections)
    lines: List[str] = []
    for title, body in sections:
        lines.append(title)
        lines.append(body.strip())
        lines.append("")
    return "\n".join(lines).strip() + "\n"


def run_pipeline_text(novel: str, *, quiet: bool = False, emit_progress: bool = False) -> str:
    """对整段正文做 AI 切章，返回带【标题】的文本（不落盘）。"""
    if not str(novel or "").strip():
        raise ValueError("输入文本为空")

    def _log(msg: str) -> None:
        if (not quiet) or emit_progress:
            print(msg, file=sys.stderr)

    _log(f"🤖 模型：{describe_model_endpoint()}")
    _log(f"📄 已读入 {len(novel)} 字")
    chunk_chars, overlap, workers = choose_chunk_plan(len(novel))
    chunks = chunk_text(novel, chunk_chars, overlap)
    workers = min(workers, len(chunks))
    _log(f"📦 分块：{len(chunks)}（≤{chunk_chars} 字/块，重叠 {overlap}，并发 {workers}）")
    outputs: List[str] = [""] * len(chunks)
    if workers <= 1 or len(chunks) <= 1:
        client = build_client()
        for idx, (a, b, piece) in enumerate(chunks):
            _log(f"🔍 第 {idx + 1}/{len(chunks)} 块 ({a}–{b})…")
            started_at = time.time()
            out = split_by_ai(client, piece, part_index=idx, total_parts=len(chunks))
            outputs[idx] = out
            _log(f"✅ 第 {idx + 1}/{len(chunks)} 块完成（耗时 {time.time() - started_at:.1f}s）")
    else:
        _log(f"⚡ 已启动并发切章（最多 {workers} 块同时请求）")
        with ThreadPoolExecutor(max_workers=workers) as executor:
            future_map = {}
            for idx, (a, b, piece) in enumerate(chunks):
                _log(f"🔍 已提交第 {idx + 1}/{len(chunks)} 块 ({a}–{b})…")
                future = executor.submit(split_chunk_job, piece, idx, len(chunks))
                future_map[future] = (idx, a, b)
            for future in as_completed(future_map):
                idx, a, b = future_map[future]
                try:
                    out, elapsed = future.result()
                except Exception as exc:
                    raise RuntimeError(f"第 {idx + 1}/{len(chunks)} 块 ({a}–{b}) AI 切章失败：{exc}") from exc
                outputs[idx] = out
                _log(f"✅ 第 {idx + 1}/{len(chunks)} 块完成（耗时 {elapsed:.1f}s，并发返回）")
    _log("🧩 已完成所有分块，开始合并结果…")
    combined = merge_continuation_pieces(outputs)
    _log("🧼 合并完成，开始规范化章节格式…")
    final = polish_output(combined)
    _log("🧪 开始硬校验章节结果…")
    errors = validate_chapter_output(novel, final)
    if errors:
        _log("⚠️ 硬校验未通过，开始按兜底规则自动补切…")
        rescued = rescue_chapter_output(novel, final)
        if rescued.strip():
            final = polish_output(rescued)
            errors = validate_chapter_output(novel, final)
        if errors:
            detail = "；".join(str(item.get("message", "")).strip() for item in errors if item.get("message"))
            _log(f"⚠️ 兜底补切后仍有告警，已按可用结果继续输出：{detail}")
        else:
            _log("✅ 兜底补切后已通过校验")
    else:
        _log("🎉 硬校验通过，切章完成")
    return final


def run_pipeline(input_path: str, output_path: str) -> None:
    novel = read_novel(input_path)
    if not novel.strip():
        raise SystemExit("输入文件为空")

    print(f"📄 已读取 {len(novel)} 字：{input_path}")
    final = run_pipeline_text(novel, quiet=False)
    with open(output_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(final)
    print(f"\n✅ 切章完成，已保存：{output_path}（共约 {len(final)} 字）")


def run_json_stdio() -> int:
    """供 Node 子进程：stdin JSON {{\"text\": \"...\"}} → stdout JSON {{ok,text}} 或 {{ok,error}}。"""
    try:
        data = json.load(sys.stdin)
        text = data.get("text", "")
        if not isinstance(text, str):
            raise TypeError("text 须为字符串")
        out = run_pipeline_text(text, quiet=True, emit_progress=True)
        json.dump({"ok": True, "text": out}, sys.stdout, ensure_ascii=False)
        return 0
    except ChapterValidationError as e:
        json.dump(
            {
                "ok": False,
                "error": str(e),
                "errorCode": "validation_failed",
                "validationErrors": e.issues,
            },
            sys.stdout,
            ensure_ascii=False,
        )
        return 1
    except Exception as e:
        json.dump(
            {
                "ok": False,
                "error": str(e),
                "errorCode": "runtime_error",
            },
            sys.stdout,
            ensure_ascii=False,
        )
        return 1


def main() -> None:
    parser = argparse.ArgumentParser(description="AI 小说自动切章（OpenAI 兼容 API）")
    parser.add_argument(
        "--json-stdio",
        action="store_true",
        help="从 stdin 读 JSON {{\"text\"}}，向 stdout 输出 {{\"ok\", \"text\"|\"error\"}}；进度在 stderr",
    )
    parser.add_argument("-i", "--input", default=INPUT_FILE, help="输入 txt")
    parser.add_argument("-o", "--output", default=OUTPUT_FILE, help="输出 txt")
    args = parser.parse_args()
    if args.json_stdio:
        raise SystemExit(run_json_stdio())
    print("📚 AI 小说自动切章工具启动…\n")
    run_pipeline(args.input, args.output)


if __name__ == "__main__":
    main()
