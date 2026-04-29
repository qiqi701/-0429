#!/usr/bin/env python3
"""
扫描七猫今日上架新书，并将可入库正文暂存到七猫 output 目录。
"""
import argparse
import json
import time
from datetime import datetime
from pathlib import Path

from download import (
    DOWNLOAD_CONFIG,
    clean_html_tags,
    default_output_dir,
    get_book_info,
    get_booklist,
    get_chapter_content,
)


def normalize_date(value):
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    if text.isdigit():
        try:
            timestamp = int(text)
            if timestamp > 10_000_000_000:
                timestamp = timestamp // 1000
            return datetime.fromtimestamp(timestamp).strftime("%Y-%m-%d")
        except (OSError, ValueError):
            return ""
    return text[:10]


def pick_shelf_date(book_info, preferred_key):
    keys = [preferred_key] if preferred_key else []
    keys.extend([
        "create_time",
        "publish_time",
        "on_shelf_time",
        "shelf_time",
        "created_at",
        "updated_at",
    ])
    seen = set()
    for key in keys:
        if not key or key in seen:
            continue
        seen.add(key)
        date_text = normalize_date(book_info.get(key))
        if date_text:
            return date_text, key
    return "", ""


def safe_filename(value):
    return "".join(c for c in value if c.isalnum() or c in " -_")


def infer_channel(book_info):
    text = " ".join(
        str(part or "").strip()
        for part in [
            book_info.get("channel"),
            book_info.get("category_1"),
            book_info.get("category_2"),
            book_info.get("class_name"),
        ]
        if str(part or "").strip()
    )
    female_keywords = (
        "言情",
        "豪门",
        "宫斗",
        "宅斗",
        "种田",
        "甜宠",
        "先婚后爱",
        "总裁",
        "萌宝",
        "快穿",
        "现实生活",
        "古代",
    )
    male_keywords = (
        "都市",
        "玄幻",
        "历史",
        "军事",
        "科幻",
        "游戏",
        "仙侠",
        "奇幻",
        "悬疑",
        "武侠",
        "都市高手",
        "传统玄幻",
    )
    if any(keyword in text for keyword in female_keywords):
        return "female"
    if any(keyword in text for keyword in male_keywords):
        return "male"
    return "neutral"


def write_book_file(book_info, chapters, seq, target_date, output_dir):
    book_id = str(book_info.get("id") or book_info.get("book_id") or "")
    book_name = book_info.get("name") or book_info.get("title") or f"书籍_{book_id or seq}"
    filename = f"qimao_{book_id}_{seq:03d}_{safe_filename(book_name)[:50]}.txt"
    filepath = output_dir / filename

    with open(filepath, "w", encoding="utf-8") as f:
        f.write(f"《{book_name}》\n")
        f.write(f"作者：{book_info.get('author', 'Unknown')}\n")
        f.write(f"字数：{book_info.get('word_count', 0)}字\n")
        f.write(f"分类：{book_info.get('category_1', '')} - {book_info.get('category_2', '')}\n")
        f.write(f"上架时间：{target_date}\n")
        f.write(f"书籍 ID: {book_id}\n")
        f.write(f"导出时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
        f.write("源：七猫 IAA | 今日新书扫描暂存\n")
        f.write("=" * 60 + "\n\n")

        for chapter in chapters:
            chapter_num = chapter.get("num", 0)
            content = clean_html_tags(chapter.get("text", ""))
            f.write(f"第{chapter_num}章\n")
            f.write("-" * 40 + "\n")
            f.write(content)
            f.write("\n\n")

    return filepath


def write_meta_snapshot(meta_file, target_date, args, items, skipped, scanned_count, total_count, finished=False):
    meta = {
        "source": "QiMao",
        "targetDate": target_date,
        "matchedCount": len(items),
        "items": items,
        "skipped": skipped,
        "filters": {
            "date": target_date,
            "channel": args.channel,
            "minWordCount": args.min_word_count,
            "maxWordCount": args.max_word_count,
            "pageSize": args.page_size,
            "chapters": args.chapters,
        },
        "scanProgress": {
            "scannedCount": scanned_count,
            "totalCount": total_count,
            "matchedCount": len(items),
            "writtenCount": len(items),
            "finished": finished,
            "updatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        },
        "note": "dateKeyUsed 记录本次用于判断上架日期的七猫字段。",
    }
    with open(meta_file, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    return meta


def main():
    parser = argparse.ArgumentParser(description="扫描七猫今日上架新书")
    parser.add_argument("--date", default=datetime.now().strftime("%Y-%m-%d"), help="目标日期 YYYY-MM-DD")
    parser.add_argument("--page-size", type=int, default=100, help="扫描书单数量")
    parser.add_argument("--chapters", type=int, default=3, help="每本暂存章节数")
    parser.add_argument("--date-key", default="", help="优先使用的上架时间字段")
    parser.add_argument("--output", default="", help="输出目录，默认 output/YYYY-MM-DD_qimao_today")
    parser.add_argument("--channel", choices=["all", "female", "male", "neutral"], default="all", help="按频道筛选")
    parser.add_argument("--min-word-count", type=int, default=0, help="最小字数")
    parser.add_argument("--max-word-count", type=int, default=0, help="最大字数")
    args = parser.parse_args()

    target_date = args.date
    output_dir = Path(args.output).expanduser().resolve() if args.output else default_output_dir() / f"{target_date}_qimao_today"
    output_dir.mkdir(parents=True, exist_ok=True)

    book_ids = get_booklist(page=1, page_size=args.page_size)
    items = []
    skipped = []
    meta_file = output_dir / f"qimao_today_meta_{target_date}.json"
    total_count = len(book_ids)

    write_meta_snapshot(
        meta_file,
        target_date,
        args,
        items,
        skipped,
        scanned_count=0,
        total_count=total_count,
        finished=False,
    )

    for index, book_id in enumerate(book_ids, 1):
        book_info = get_book_info(book_id)
        time.sleep(DOWNLOAD_CONFIG["qps_delay"])
        if not book_info:
            skipped.append({"sourceBookId": book_id, "reason": "empty_book_info"})
            write_meta_snapshot(meta_file, target_date, args, items, skipped, index, total_count, finished=False)
            print(f"[进度] 已扫 {index}/{total_count} 本，命中 {len(items)} 本，已写入 {len(items)} 本，当前：书籍 {book_id} 信息为空")
            continue

        shelf_date, date_key_used = pick_shelf_date(book_info, args.date_key)
        book_name = book_info.get("name") or book_info.get("title") or str(book_id)
        if shelf_date != target_date:
            skipped.append({
                "sourceBookId": book_id,
                "reason": "date_mismatch",
                "shelfDate": shelf_date,
                "dateKeyUsed": date_key_used,
            })
            write_meta_snapshot(meta_file, target_date, args, items, skipped, index, total_count, finished=False)
            print(f"[进度] 已扫 {index}/{total_count} 本，命中 {len(items)} 本，已写入 {len(items)} 本，当前跳过：《{book_name}》 上架日期 {shelf_date or '未知'}")
            continue

        channel = infer_channel(book_info)
        if args.channel != "all" and channel != args.channel:
            skipped.append({
                "sourceBookId": book_id,
                "reason": "channel_mismatch",
                "channel": channel,
            })
            write_meta_snapshot(meta_file, target_date, args, items, skipped, index, total_count, finished=False)
            print(f"[进度] 已扫 {index}/{total_count} 本，命中 {len(items)} 本，已写入 {len(items)} 本，当前跳过：《{book_name}》 频道 {channel}")
            continue

        word_count = int(book_info.get("word_count") or 0)
        if args.min_word_count and word_count < args.min_word_count:
            skipped.append({
                "sourceBookId": book_id,
                "reason": "min_word_count",
                "wordCount": word_count,
            })
            write_meta_snapshot(meta_file, target_date, args, items, skipped, index, total_count, finished=False)
            print(f"[进度] 已扫 {index}/{total_count} 本，命中 {len(items)} 本，已写入 {len(items)} 本，当前跳过：《{book_name}》 字数 {word_count}")
            continue
        if args.max_word_count and word_count > args.max_word_count:
            skipped.append({
                "sourceBookId": book_id,
                "reason": "max_word_count",
                "wordCount": word_count,
            })
            write_meta_snapshot(meta_file, target_date, args, items, skipped, index, total_count, finished=False)
            print(f"[进度] 已扫 {index}/{total_count} 本，命中 {len(items)} 本，已写入 {len(items)} 本，当前跳过：《{book_name}》 字数 {word_count}")
            continue

        chapters = get_chapter_content(book_id)[: args.chapters]
        time.sleep(DOWNLOAD_CONFIG["qps_delay"])
        if not chapters:
            skipped.append({"sourceBookId": book_id, "reason": "empty_chapters"})
            write_meta_snapshot(meta_file, target_date, args, items, skipped, index, total_count, finished=False)
            print(f"[进度] 已扫 {index}/{total_count} 本，命中 {len(items)} 本，已写入 {len(items)} 本，当前跳过：《{book_name}》 无免费章节")
            continue

        filepath = write_book_file(book_info, chapters, len(items) + 1, target_date, output_dir)
        items.append({
            "sourceBookId": int(book_id) if str(book_id).isdigit() else str(book_id),
            "title": book_info.get("name") or book_info.get("title") or "",
            "author": book_info.get("author") or "",
            "wordCount": word_count,
            "chapterCount": len(chapters),
            "categoryText": " - ".join(
                item for item in [book_info.get("category_1", ""), book_info.get("category_2", "")] if item
            ),
            "channel": channel,
            "shelfDate": shelf_date,
            "onShelfTime": shelf_date,
            "latestUpdateTime": shelf_date,
            "dateKeyUsed": date_key_used,
            "file": str(filepath),
        })
        write_meta_snapshot(meta_file, target_date, args, items, skipped, index, total_count, finished=False)
        print(f"[进度] 已扫 {index}/{total_count} 本，命中 {len(items)} 本，已写入 {len(items)} 本，当前命中：《{book_name}》")
    meta = write_meta_snapshot(
        meta_file,
        target_date,
        args,
        items,
        skipped,
        scanned_count=total_count,
        total_count=total_count,
        finished=True,
    )

    print(json.dumps({
        "success": True,
        "targetDate": target_date,
        "matchedCount": len(items),
        "outputDir": str(output_dir),
        "metaFile": str(meta_file),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
