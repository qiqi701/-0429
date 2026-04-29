#!/usr/bin/env python3
"""补齐素材库/小说库历史正文文件的来源与时间头信息。"""
from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

from config import NOVEL_DIR


HEADER_DIVIDER = "============================================================"


def date_from_filename(stem: str, imported_at: str) -> str:
    match = re.search(r"_(\d{4}-\d{2}-\d{2})$", stem)
    if match:
        return match.group(1)
    short = re.search(r"_(\d{4})$", stem)
    if short:
        year = (re.match(r"(\d{4})", imported_at or "") or [str(datetime.now().year)])[0]
        value = short.group(1)
        return f"{year}-{value[:2]}-{value[2:]}"
    date_match = re.search(r"(\d{4}-\d{2}-\d{2})", imported_at or "")
    if date_match:
        return date_match.group(1)
    return datetime.fromtimestamp(0).strftime("%Y-%m-%d")


def infer_source(text: str, filename: str) -> str:
    sample = f"{filename}\n{text[:1200]}"
    if re.search(r"源[:：]\s*七猫|七猫 IAA|_七猫新书_", sample, re.I):
        return "七猫 IAA | 与番茄输出目录完全隔离"
    return "番茄小说 | 本地小说库"


def find_line(text: str, patterns: tuple[str, ...]) -> str:
    for pattern in patterns:
        match = re.search(pattern, text, re.M | re.I)
        if match:
            return match.group(1).strip()
    return ""


def normalize_file(path: Path) -> bool:
    text = path.read_text(encoding="utf-8")
    if HEADER_DIVIDER not in text:
        return False

    header, body = text.split(HEADER_DIVIDER, 1)
    lines = [line.rstrip() for line in header.splitlines() if line.strip()]
    imported_at = find_line(header, (r"^(?:导出时间|下载时间)[:：]\s*(.+)$",))
    if not imported_at:
        imported_at = datetime.fromtimestamp(path.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S")

    source = infer_source(text, path.name)
    shelf_date = find_line(header, (r"^上架时间[:：]\s*(.+)$",))
    if not shelf_date:
        shelf_date = date_from_filename(path.stem, imported_at)

    has_source = any(re.match(r"^源[:：]", line) for line in lines)
    has_shelf = any(re.match(r"^上架时间[:：]", line) for line in lines)
    has_import = any(re.match(r"^(?:导出时间|下载时间)[:：]", line) for line in lines)

    next_lines: list[str] = []
    inserted_shelf = False
    inserted_import = False
    inserted_source = False

    for line in lines:
        if re.match(r"^上架时间[:：]", line):
            next_lines.append(f"上架时间：{shelf_date[:10]}")
            inserted_shelf = True
            continue
        if re.match(r"^(?:导出时间|下载时间)[:：]", line):
            label = "导出时间" if "七猫" in source else "下载时间"
            next_lines.append(f"{label}：{imported_at}")
            inserted_import = True
            continue
        if re.match(r"^源[:：]", line):
            next_lines.append(f"源：{source}")
            inserted_source = True
            continue

        next_lines.append(line)

        if not has_shelf and not inserted_shelf and re.match(r"^(?:书籍\s*ID|BookID)[:：]", line):
            next_lines.append(f"上架时间：{shelf_date[:10]}")
            inserted_shelf = True

    if not has_import and not inserted_import:
        insert_at = 3 if len(next_lines) >= 3 else len(next_lines)
        label = "导出时间" if "七猫" in source else "下载时间"
        next_lines.insert(insert_at, f"{label}：{imported_at}")
    if not has_source and not inserted_source:
        insert_at = 4 if len(next_lines) >= 4 else len(next_lines)
        next_lines.insert(insert_at, f"源：{source}")
    if not has_shelf and not inserted_shelf:
        insert_at = 4 if len(next_lines) >= 4 else len(next_lines)
        next_lines.insert(insert_at, f"上架时间：{shelf_date[:10]}")

    normalized = "\n".join(next_lines).rstrip() + f"\n{HEADER_DIVIDER}{body}"
    if normalized == text:
        return False

    path.write_text(normalized, encoding="utf-8")
    return True


def main() -> None:
    changed = 0
    scanned = 0
    for path in sorted(NOVEL_DIR.glob("*.txt")):
        scanned += 1
        if normalize_file(path):
            changed += 1
            print(f"updated {path.name}")
    print(f"scanned={scanned} changed={changed}")


if __name__ == "__main__":
    main()
