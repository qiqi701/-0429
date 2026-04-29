#!/usr/bin/env python3
"""
按用户勾选的 book_id 下载番茄小说正文，写入「模板制作/素材库/小说库」等目录。

落盘后的 .txt 与前端/侧车/批量流水线共用同一套章节规则（见「前端代码/src/utils/novelChapters.ts」
与「模板制作/utils_text.py」模块注释），摘要如下：
- 「第N章」「第一章」及「第1章 整本」等行首分节。
- 独立行的 01、02、03、整行「分章10」或 1～9999 等会按序分节（工具链内「分章NN」；无全文字数门槛，见 novelChapters.ts）。
"""
import argparse
import json
import os
import time
from datetime import datetime
from pathlib import Path

from client import TomatoAPIClient


BASE_DIR = Path(__file__).parent
_BATCH_ROOT = BASE_DIR.parent.parent
DEFAULT_OUTPUT_DIR = _BATCH_ROOT / "模板制作" / "素材库" / "小说库"

CACHE_FILE = BASE_DIR / "cache" / "monitor" / "all_books_cache.json"

DOWNLOAD_CONFIG = {
    "chapters_per_book": 2,
    "qps_delay": 0.5,
    "timeout": 30,
}


def disable_proxy_env():
    for key in (
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
    ):
        os.environ.pop(key, None)


disable_proxy_env()
API_CLIENT = TomatoAPIClient.from_env(BASE_DIR, timeout=30)


def parse_args():
    parser = argparse.ArgumentParser(description="下载用户勾选的番茄小说正文")
    parser.add_argument(
        "--book-id",
        dest="book_ids",
        action="append",
        required=True,
        help="番茄小说 book_id，可重复传入",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_DIR,
        help="输出目录，默认写入模板制作/素材库/小说库",
    )
    return parser.parse_args()


def load_cached_books():
    with open(CACHE_FILE, "r", encoding="utf-8") as f:
        raw = json.load(f)

    books = raw if isinstance(raw, list) else list((raw or {}).values())
    return {
        str(book.get("book_id") or book.get("id") or ""): book
        for book in books
        if str(book.get("book_id") or book.get("id") or "").strip()
    }


def load_selected_books(book_ids):
    books_by_id = load_cached_books()
    selected = []
    seen = set()
    missing = []

    for book_id in book_ids:
        normalized = str(book_id).strip()
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        book = books_by_id.get(normalized)
        if book:
            selected.append(book)
        else:
            missing.append(normalized)

    return selected, missing


def get_chapter_list(book_id):
    try:
        result = API_CLIENT.get(
            "content/chapter_list/v1/",
            {"book_id": book_id},
            timeout=DOWNLOAD_CONFIG["timeout"],
        )
        if result.get("code") == 200:
            return {"success": True, "chapters": result.get("data", [])}
        return {"success": False, "error": result.get("msg") or result.get("message")}
    except Exception as e:
        return {"success": False, "error": str(e)}


def get_chapter_content(book_id, chapter_id):
    try:
        result = API_CLIENT.get(
            "content/chapter_detail/v1/",
            {"book_id": book_id, "chapter_id": chapter_id},
            timeout=DOWNLOAD_CONFIG["timeout"],
        )
        if result.get("code") == 200:
            return {
                "success": True,
                "content": result.get("content", ""),
                "chapter_name": result.get("chapter_name", ""),
            }
        return {"success": False, "error": result.get("msg") or result.get("message")}
    except Exception as e:
        return {"success": False, "error": str(e)}


def save_book(book, chapters, seq, output_dir):
    output_dir.mkdir(parents=True, exist_ok=True)
    safe_name = "".join(c for c in book["book_name"] if c.isalnum() or c in " -_")
    filename = f"{seq:03d}_{safe_name[:50]}_手动选择_{datetime.now().strftime('%m%d')}.txt"
    filepath = output_dir / filename

    with open(filepath, "w", encoding="utf-8") as f:
        f.write(f"《{book['book_name']}》\n")
        f.write(f"作者：{book['author']}\n")
        f.write(f"字数：{book.get('word_count', 0)}字\n")
        f.write(f"标签：{book.get('category_text', '')}\n")
        f.write(f"上架时间：{book.get('on_shelf_time', '')}\n")
        f.write(f"BookID: {book['book_id']}\n")
        f.write(f"下载时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
        f.write("=" * 60 + "\n\n")

        for index, chapter in enumerate(chapters, 1):
            f.write(f"第{index}章 {chapter['chapter_name']}\n")
            f.write("-" * 40 + "\n")
            f.write(chapter["content"])
            f.write("\n\n")

    return filepath


def main():
    args = parse_args()
    output_dir = args.output.expanduser().resolve()
    books, missing = load_selected_books(args.book_ids)

    print("=" * 60)
    print("📚 下载用户勾选的番茄小说")
    print(f"   日期：{datetime.now().strftime('%Y-%m-%d')}")
    print(f"   书籍数：{len(args.book_ids)}")
    print("=" * 60)

    if missing:
        print("\n⚠️ 以下 book_id 未在缓存中找到，将跳过：")
        for book_id in missing:
            print(f"   - {book_id}")

    if not books:
        print("\n❌ 没有可下载的书籍，任务结束")
        raise SystemExit(1)

    print("\n📖 待下载书籍:")
    for index, book in enumerate(books, 1):
        print(
            f"   {index}. 《{book['book_name']}》 - {book['author']} ({book.get('word_count', 0):,}字)"
        )

    print(f"\n📥 开始下载...（每本前 {DOWNLOAD_CONFIG['chapters_per_book']} 章）\n")

    success_count = 0
    failed_books = []

    for index, book in enumerate(books, 1):
        book_id = book["book_id"]
        book_name = book["book_name"]

        print(f"[{index}/{len(books)}] 《{book_name}》")

        chapter_result = get_chapter_list(book_id)
        time.sleep(DOWNLOAD_CONFIG["qps_delay"])

        if not chapter_result["success"]:
            print(f"   ❌ 获取章节失败：{chapter_result['error']}")
            failed_books.append({"book": book, "error": chapter_result["error"]})
            continue

        chapters = chapter_result["chapters"]
        if not chapters:
            print("   ⚠️ 无章节")
            failed_books.append({"book": book, "error": "No chapters"})
            continue

        download_count = min(DOWNLOAD_CONFIG["chapters_per_book"], len(chapters))
        downloaded_chapters = []

        for chapter_index in range(download_count):
            chapter = chapters[chapter_index]
            chapter_id = chapter.get("id") or chapter.get("chapter_id")
            chapter_name = chapter.get("title") or chapter.get(
                "chapter_name", f"第{chapter_index + 1}章"
            )

            content_result = get_chapter_content(book_id, chapter_id)
            time.sleep(DOWNLOAD_CONFIG["qps_delay"])

            if content_result["success"]:
                downloaded_chapters.append(
                    {
                        "chapter_name": chapter_name,
                        "content": content_result["content"],
                    }
                )
            else:
                print(f"   ⚠️ 第{chapter_index + 1}章下载失败：{content_result['error']}")

        if downloaded_chapters:
            filepath = save_book(book, downloaded_chapters, index, output_dir)
            print(f"   ✅ 下载 {len(downloaded_chapters)} 章 → {filepath.name[:60]}...")
            success_count += 1
        else:
            print("   ❌ 无有效章节")
            failed_books.append({"book": book, "error": "No content downloaded"})

    print("\n" + "=" * 60)
    print("📊 下载汇总")
    print("=" * 60)
    print(f"   成功：{success_count} 本")
    print(f"   失败：{len(failed_books)} 本")
    print(f"   输出目录：{output_dir}")

    if failed_books:
        print("\n⚠️ 失败记录:")
        for failed in failed_books:
            print(f"   - 《{failed['book']['book_name']}》: {failed['error']}")

    print("=" * 60)


if __name__ == "__main__":
    main()
