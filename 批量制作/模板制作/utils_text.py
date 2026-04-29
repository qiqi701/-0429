"""
章节切分与正文工具（与「前端代码/src/utils/novelChapters.ts」行为对齐）。

识别规则（摘要）：
- 行首「第N章…」为分节标题；含「第1章 整本」等合并本标题，不作噪声丢弃。
- **独立行** 纯数字仅在 **零填充格式**（如 `01`、`002`）时作分节；**整行 `分章10`**（部分导出会写此格式）继续作分节，**不**看全文字数。
"""
import json
import re
from pathlib import Path


CHAPTER_TITLE_PATTERN = re.compile(r"(第[一二三四五六七八九十百千万零两0-9]+章[^\n<]{0,40})")

# 与 novelChapters.RX_FENZHANG_LINE 一致（导出中常见「分章10」整行）
_FENZHANG_LINE = re.compile(r"^分章(?:0[1-9]|[1-9]\d{0,3})$")
_NOVEL_CHAPTERS_SIDECAR_SUFFIX = ".chapters.v1.json"


def _normalize_line_ascii_digits(s):
    """全角 ０-９ → 半角 0-9，与 novelChapters.normalizeLineAsciiDigits 一致。"""
    out = []
    for c in s:
        if "\uff10" <= c <= "\uff19":
            out.append(chr(ord(c) - 0xFF10 + 0x30))
        else:
            out.append(c)
    return "".join(out)


def _is_standalone_numeric_chapter_marker(line):
    normalized = _normalize_line_ascii_digits((line or "").strip())
    if not re.fullmatch(r"0\d{1,3}", normalized):
        return False
    return int(normalized) >= 1


def is_meta_chapter_title(line):
    line = line.strip()
    # 不再因含「整本」一律排除：如「第1章 整本」是有效合并本标题。仅过滤明显运营/榜单行。
    if re.fullmatch(r"第[0-9]+章\s*[0-9]+\s*[kK千万]?(?:\+\s*新书)?", line):
        return True
    if re.fullmatch(r"第[0-9]+章\s*今日(?:新书|上架|13kTop\d+)", line):
        return True
    if re.search(r"整本", line) and re.search(r"[kK＋+万千]", line) and re.search(r"第[0-9]+章", line):
        return True
    return False


def get_novel_info(filename):
    stem = Path(filename).stem
    match = re.match(r"(\d+)_(.+?)_(.+?)_(.+)$", stem)
    if not match:
        return None
    return {
        # 与 batch_sop_v2.parse_seq_filter 的 zfill(3) 及前端传入的 --seq 对齐，避免 1 与 001 不匹配导致 0 个成片仍退出码 0
        "序号": match.group(1).zfill(3),
        "小说名": match.group(2),
        "章节": match.group(3),
        "日期": match.group(4),
    }


def chapter_no_sort_key(chapter_no_text):
    numbers = re.findall(r"\d+", chapter_no_text)
    if numbers:
        return int(numbers[0])

    cn_map = {
        "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
        "六": 6, "七": 7, "八": 8, "九": 9,
    }
    unit_map = {"十": 10, "百": 100, "千": 1000, "万": 10000}
    section = 0
    number = 0
    for char in chapter_no_text:
        if char in cn_map:
            number = cn_map[char]
        elif char in unit_map:
            unit = unit_map[char]
            if number == 0:
                number = 1
            section += number * unit
            number = 0
    total = section + number
    return total if total > 0 else 999999


def sanitize_filename(text):
    return text.replace("/", "_").replace("\\", "_").strip()


def html_to_raw_lines(text):
    content = re.sub(r"<p[^>]*>", "\n", text)
    content = re.sub(r"</p>", "\n", content)
    content = re.sub(r"<[^>]+>", "", content)
    return [line.strip() for line in content.split("\n") if line.strip()]


def is_chapter_heading(line):
    line = line.strip()
    if not line:
        return False
    if re.fullmatch(r"第[一二三四五六七八九十百千万零两0-9]+章(?:\s*[^\n]{0,30})?", line):
        return True
    if re.fullmatch(r"第[一二三四五六七八九十百千万零两0-9]+章\s+第[一二三四五六七八九十百千万零两0-9]+章", line):
        return True
    st = _normalize_line_ascii_digits(line)
    if _FENZHANG_LINE.fullmatch(st):
        return True
    if _is_standalone_numeric_chapter_marker(st):
        return True
    return False


def find_standalone_numeric_chapter_starts(text):
    """独立一行、仅零填充数字（如 01 / 002，可全角）的分节。位置为该行首字符索引。"""
    out = []
    pos = 0
    for raw in text.split("\n"):
        s = raw.rstrip("\r")
        st = s.strip()
        st_norm = _normalize_line_ascii_digits(st) if st else st
        if st and _is_standalone_numeric_chapter_marker(st_norm):
            dpos = 0
            for i, ch in enumerate(s):
                if ch not in " \t\u3000":
                    dpos = i
                    break
            out.append((pos + dpos, f"分章{st_norm}"))
        pos += len(raw) + 1
    return out


def find_fenzhang_labeled_chapter_starts(text):
    """独立一行 `分章10` 等形式（与纯数字行同质）。位置为该行首字符索引。"""
    out = []
    pos = 0
    for raw in text.split("\n"):
        s = raw.rstrip("\r")
        st = s.strip()
        st_norm = _normalize_line_ascii_digits(st) if st else st
        if st and _FENZHANG_LINE.fullmatch(st_norm):
            dpos = 0
            for i, ch in enumerate(s):
                if ch not in " \t\u3000":
                    dpos = i
                    break
            out.append((pos + dpos, st_norm))
        pos += len(raw) + 1
    return out


def _load_matching_sidecar(filepath):
    sidecar_path = Path(str(filepath) + _NOVEL_CHAPTERS_SIDECAR_SUFFIX)
    if not sidecar_path.exists():
        return None
    try:
        payload = json.loads(sidecar_path.read_text(encoding="utf-8"))
    except Exception:
        return None

    if not isinstance(payload, dict) or payload.get("version") != 1:
        return None
    if not isinstance(payload.get("sections"), list):
        return None

    stat = filepath.stat()
    try:
        source_size_ok = int(payload.get("sourceSize")) == int(stat.st_size)
        source_mtime_ok = abs(float(payload.get("sourceMtimeMs")) - float(stat.st_mtime * 1000.0)) <= 10.0
    except Exception:
        return None

    if not source_size_ok or not source_mtime_ok:
        return None
    return payload


def _chapters_from_sidecar_payload(payload):
    sections = payload.get("sections") or []
    has_real_chapter = any(
        isinstance(section, dict)
        and isinstance(section.get("chapterNo"), int)
        and section.get("chapterNo") >= 1
        and str(section.get("body") or "").strip()
        for section in sections
    )
    prepared = []
    fallback_no = 0
    for section in sections:
        if not isinstance(section, dict):
            continue
        title = str(section.get("title") or "").strip()
        if title == "篇首 / 元信息":
            continue
        if has_real_chapter and title == "全文":
            continue
        body = str(section.get("body") or "")
        original_lines = [line.strip() for line in body.splitlines() if line.strip()]
        had_leading_intro = bool(
            original_lines and re.match(r"^(导语|简介|前言|序言)(?:[:：].*)?$", original_lines[0], re.I)
        )
        raw_lines = strip_front_matter(original_lines)
        raw_lines = strip_chapter_leading_promo_lines(raw_lines)
        raw_lines = [line for line in raw_lines if len(line) > 2]
        chapter_no = section.get("chapterNo")
        if not isinstance(chapter_no, int) or chapter_no < 1:
            fallback_no += 1
            chapter_no = fallback_no
        else:
            fallback_no = max(fallback_no, chapter_no)
        display_title = title or f"第{chapter_no}章"
        prepared.append({
            "title": display_title,
            "chapter_no": chapter_no,
            "raw_lines": raw_lines,
            "had_leading_intro": had_leading_intro,
        })
    chapters = []
    for index, item in enumerate(prepared):
        if not item["raw_lines"]:
            continue
        if (
            re.match(r"^第[一二三四五六七八九十百千万零两0-9０-９]+\s*章\s*整本", item["title"])
            and item["had_leading_intro"]
            and any(
                later["chapter_no"] == item["chapter_no"] and later["raw_lines"]
                for later in prepared[index + 1:]
            )
        ):
            continue
        chapters.append({
            "chapter_title": item["title"],
            "chapter_no": item["chapter_no"],
            "raw_lines": item["raw_lines"],
        })
    return chapters


def collect_chapter_split_points(text):
    """合并「第N章…」、纯数字分节、「分章NN」行，按 character position 去重，同位保留第N章式。"""
    points = []
    for m in CHAPTER_TITLE_PATTERN.finditer(text):
        line0 = m.group(0).split("\n")[0]
        if is_meta_chapter_title(line0):
            continue
        points.append((m.start(), line0.strip(), 0))
    for start_pos, title in find_standalone_numeric_chapter_starts(text):
        points.append((start_pos, title, 1))
    for start_pos, title in find_fenzhang_labeled_chapter_starts(text):
        points.append((start_pos, title, 1))
    points.sort(key=lambda x: (x[0], x[2]))
    out = []
    for p in points:
        if not out or out[-1][0] != p[0]:
            out.append((p[0], p[1]))
    return out


def is_noise_line(line):
    line = line.strip()
    if not line:
        return False
    if bool(re.fullmatch(r"[-=]{3,}", line)):
        return True
    if "整本" in line:
        # 与 novelChapters.RX_DIZHANG_WHOLE_BOOK_HEAD 一致：「第N章 整本」是正式分节，不是运营噪声
        if re.match(r"^第[一二三四五六七八九十百千万零两0-9０-９]+\s*章\s*整本", line):
            return False
        return True
    return False


def strip_chapter_leading_promo_lines(raw_lines):
    """
    去掉章内正文前的营销/玩梗/【站短】等行（常见于七猫等源），避免滚进成片。
    在 strip_chapter_heading 之后调用。
    """
    if not raw_lines:
        return raw_lines
    lines = list(raw_lines)
    while lines:
        s = lines[0].strip()
        if not s:
            lines.pop(0)
            continue
        # 开头是「导语：/简介：」时，整段钩子文应跳到真正章节标题处
        if re.match(r"^(导语|简介|前言|序言)(?:[:：].*)?$", s, re.I):
            next_heading_idx = None
            for idx in range(1, len(lines)):
                if is_chapter_heading(lines[idx].strip()):
                    next_heading_idx = idx
                    break
            if next_heading_idx is not None:
                lines = lines[next_heading_idx:]
                continue
            lines.pop(0)
            continue
        # 整行仅全角【……】
        if re.fullmatch(r"【[^】]+】", s):
            lines.pop(0)
            continue
        # 无【】时仍可能残留 PS/推广/脑子梗（预处理前或部分清洗后）
        if re.match(r"^ps[:：]", s, re.I):
            lines.pop(0)
            continue
        if "脑子寄存" in s or "脑子请扔掉" in s or ("寄存处" in s and "脑子" in s):
            lines.pop(0)
            continue
        if "本人新书发布" in s or ("欢迎新老朋友" in s and "品尝" in s):
            lines.pop(0)
            continue
        if re.match(r"^懂[？?！!…。\s]*$", s) or s in ("懂？", "懂?"):
            lines.pop(0)
            continue
        break
    return lines


def strip_chapter_heading(raw_lines):
    cleaned = []
    skipped_heading = False
    for line in raw_lines:
        stripped = line.strip()
        if not stripped:
            continue
        if is_noise_line(stripped):
            continue
        if not skipped_heading and is_chapter_heading(stripped):
            skipped_heading = True
            continue
        cleaned.append(stripped)
    return cleaned


def is_front_matter_line(line):
    line = line.strip()
    if not line:
        return True
    meta_prefixes = (
        "作者：", "字数：", "标签：", "分类：", "上架时间：", "下载时间：", "导出时间：", "章节数：", "源：", "书籍 ID：", "书籍ID：", "BookID:",
        "作者:", "字数:", "标签:", "分类:", "上架时间:", "下载时间:", "导出时间:", "章节数:", "源:", "书籍 ID:", "书籍ID:", "BookID:",
    )
    if line.startswith("《") and line.endswith("》"):
        return True
    if line.startswith(meta_prefixes):
        return True
    if bool(re.fullmatch(r"[=\-]{8,}", line)):
        return True
    return False


def strip_front_matter(raw_lines):
    cleaned = []
    started = False
    for line in raw_lines:
        stripped = line.strip()
        if not stripped:
            continue
        if not started:
            if is_front_matter_line(stripped):
                continue
            started = True
        cleaned.append(stripped)
    return cleaned


def split_text_into_chapters(filepath, allow_fallback_first_chapter=False):
    sidecar_payload = _load_matching_sidecar(filepath)
    if sidecar_payload is not None:
        sidecar_chapters = _chapters_from_sidecar_payload(sidecar_payload)
        if sidecar_chapters:
            return sidecar_chapters

    text = filepath.read_text(encoding="utf-8")
    split_points = collect_chapter_split_points(text)

    if not split_points:
        if not allow_fallback_first_chapter:
            return None
        chapter_label = "第1章"
        raw_lines = [line for line in html_to_raw_lines(text) if len(line) > 2]
        raw_lines = strip_front_matter(raw_lines)
        raw_lines = strip_chapter_heading(raw_lines)
        raw_lines = strip_chapter_leading_promo_lines(raw_lines)
        return [{
            "chapter_title": chapter_label,
            "chapter_no": 1,
            "raw_lines": raw_lines,
        }]

    chapters = []
    chapter_no = 0
    for index, (start, _point_title) in enumerate(split_points):
        end = split_points[index + 1][0] if index + 1 < len(split_points) else len(text)
        chunk = text[start:end]
        raw_lines = html_to_raw_lines(chunk)
        if not raw_lines:
            continue
        chapter_no += 1
        title = raw_lines[0]
        ts = title.strip()
        ts_norm = _normalize_line_ascii_digits(ts)
        if _FENZHANG_LINE.fullmatch(ts_norm):
            display_title = ts_norm
        elif _is_standalone_numeric_chapter_marker(ts_norm):
            display_title = f"分章{ts_norm}"
        else:
            display_title = ts
        content_lines = strip_chapter_heading(raw_lines)
        content_lines = strip_front_matter(content_lines)
        content_lines = strip_chapter_leading_promo_lines(content_lines)
        chapters.append({
            "chapter_title": display_title,
            "chapter_no": chapter_no,
            "raw_lines": [line for line in content_lines if len(line) > 2],
        })
    return chapters
