#!/usr/bin/env python3
"""章节分离脚本 - 将第3章及以后放到不合格目录"""
from config import CHAPTER_LIMIT_PER_NOVEL, NOVEL_DIR, PROCESSED_DIR, REJECTED_DIR
from utils_text import get_novel_info, sanitize_filename, split_text_into_chapters

REJECTED_DIR.mkdir(parents=True, exist_ok=True)

files = list(NOVEL_DIR.glob("*.txt"))
processed = 0
skipped = 0

for f in files:
    info = get_novel_info(f.name)
    if not info:
        print(f"跳过: {f.name} (无法解析)")
        skipped += 1
        continue

    chapters = split_text_into_chapters(f)
    if not chapters:
        print(f"跳过: {f.name} (未识别到章节)")
        skipped += 1
        continue

    valid_chapters = chapters[:CHAPTER_LIMIT_PER_NOVEL]
    reject_chapters = chapters[CHAPTER_LIMIT_PER_NOVEL:]

    if not reject_chapters:
        print(f"跳过: {f.name} (无需分离)")
        continue

    seq_str = info["序号"].zfill(3)
    novel_safe = sanitize_filename(info["小说名"])
    today = info.get("日期", "2026-04-20")

    reject_file = REJECTED_DIR / f"{seq_str}_{novel_safe}_后续章节_{today}.txt"
    with open(reject_file, "w", encoding="utf-8") as out:
        for ch in reject_chapters:
            out.write(f"=== {ch['chapter_title']} ===\n")
            out.write("\n".join(ch["raw_lines"]) + "\n\n")

    print(f"已分离: {reject_file.name}")
    processed += 1

print(f"\n完成! 处理: {processed}, 跳过: {skipped}")
print(f"不合格目录: {REJECTED_DIR}")