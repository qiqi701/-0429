#!/usr/bin/env python3
"""
下载今天上架的 30 本小说全文
"""
import json
import os
import time
from pathlib import Path
from datetime import datetime
from client import TomatoAPIClient

# ===================== 配置区域 =====================
BASE_DIR = Path(__file__).parent
# 与小说库一致：模板制作/素材库/小说库（已下载小说本地库）
_BATCH_ROOT = BASE_DIR.parent.parent  # 批量制作
OUTPUT_DIR = _BATCH_ROOT / "模板制作" / "素材库" / "小说库"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

def disable_proxy_env():
    for key in (
        "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
        "http_proxy", "https_proxy", "all_proxy", "no_proxy",
    ):
        os.environ.pop(key, None)


disable_proxy_env()
API_CLIENT = TomatoAPIClient.from_env(BASE_DIR, timeout=30)

# 缓存文件
CACHE_FILE = BASE_DIR / "cache" / "monitor" / "all_books_cache.json"

# 下载配置
DOWNLOAD_CONFIG = {
    "max_books": 30,
    "chapters_per_book": 2,
    "qps_delay": 0.5,
    "timeout": 30,
}

# ==================================================

def get_chapter_list(book_id):
    """获取章节列表"""
    try:
        result = API_CLIENT.get(
            "content/chapter_list/v1/",
            {"book_id": book_id},
            timeout=DOWNLOAD_CONFIG["timeout"],
        )
        if result.get("code") == 200:
            return {"success": True, "chapters": result.get("data", [])}
        else:
            return {"success": False, "error": result.get("msg") or result.get("message")}
    except Exception as e:
        return {"success": False, "error": str(e)}


def get_chapter_content(book_id, chapter_id):
    """获取章节内容"""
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
                "chapter_name": result.get("chapter_name", "")
            }
        else:
            return {"success": False, "error": result.get("msg") or result.get("message")}
    except Exception as e:
        return {"success": False, "error": str(e)}


def save_book(book, chapters, seq):
    """保存书籍到文件"""
    safe_name = "".join(c for c in book['book_name'] if c.isalnum() or c in ' -_')
    filename = f"{seq:03d}_{safe_name[:50]}_今日新书_{datetime.now().strftime('%m%d')}.txt"
    filepath = OUTPUT_DIR / filename
    
    with open(filepath, 'w', encoding='utf-8') as f:
        f.write(f"《{book['book_name']}》\n")
        f.write(f"作者：{book['author']}\n")
        f.write(f"字数：{book.get('word_count', 0)}字\n")
        f.write(f"标签：{book.get('category_text', '')}\n")
        f.write(f"上架时间：{book.get('on_shelf_time', '')}\n")
        f.write(f"BookID: {book['book_id']}\n")
        f.write(f"下载时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
        f.write("=" * 60 + "\n\n")
        
        for i, chapter in enumerate(chapters, 1):
            f.write(f"第{i}章 {chapter['chapter_name']}\n")
            f.write("-" * 40 + "\n")
            f.write(chapter['content'])
            f.write("\n\n")
    
    return filepath


def load_today_books():
    """加载今天上架的书籍"""
    today = datetime.now().strftime("%Y-%m-%d")
    
    with open(CACHE_FILE, 'r', encoding='utf-8') as f:
        books = json.load(f)
    
    today_books = []
    for book_id, book in books.items():
        if book.get('on_shelf_time') == today:
            today_books.append(book)
    
    # 按上架时间排序
    today_books.sort(key=lambda x: x.get('latest_update_time', ''), reverse=True)
    
    return today_books[:DOWNLOAD_CONFIG["max_books"]]


def main():
    print("=" * 60)
    print(f"📚 下载今天上架的 {DOWNLOAD_CONFIG['max_books']} 本小说")
    print(f"   日期：{datetime.now().strftime('%Y-%m-%d')}")
    print("=" * 60)
    
    # 加载书籍列表
    print("\n📂 加载今日新书列表...")
    books = load_today_books()
    print(f"   找到 {len(books)} 本")
    
    if len(books) < DOWNLOAD_CONFIG["max_books"]:
        print(f"   ⚠️ 今日新书不足 {DOWNLOAD_CONFIG['max_books']} 本，下载全部 {len(books)} 本")
    
    print(f"\n📖 待下载书籍:")
    for i, book in enumerate(books, 1):
        print(f"   {i}. 《{book['book_name']}》- {book['author']} ({book['word_count']}字)")
    
    # 开始下载
    print(f"\n📥 开始下载...（每本前 {DOWNLOAD_CONFIG['chapters_per_book']} 章）\n")
    
    success_count = 0
    failed_books = []
    
    for i, book in enumerate(books, 1):
        book_id = book['book_id']
        book_name = book['book_name']
        
        print(f"[{i}/{len(books)}] 《{book_name}》")
        
        # 获取章节列表
        chapter_result = get_chapter_list(book_id)
        time.sleep(DOWNLOAD_CONFIG["qps_delay"])
        
        if not chapter_result["success"]:
            print(f"   ❌ 获取章节失败：{chapter_result['error']}")
            failed_books.append({'book': book, 'error': chapter_result['error']})
            continue
        
        chapters = chapter_result["chapters"]
        if not chapters:
            print(f"   ⚠️ 无章节")
            failed_books.append({'book': book, 'error': 'No chapters'})
            continue
        
        # 下载指定数量的章节
        download_count = min(DOWNLOAD_CONFIG["chapters_per_book"], len(chapters))
        downloaded_chapters = []
        
        for j in range(download_count):
            chapter = chapters[j]
            chapter_id = chapter.get('id') or chapter.get('chapter_id')
            chapter_name = chapter.get('title') or chapter.get('chapter_name', f'第{j+1}章')
            
            content_result = get_chapter_content(book_id, chapter_id)
            time.sleep(DOWNLOAD_CONFIG["qps_delay"])
            
            if content_result["success"]:
                downloaded_chapters.append({
                    'chapter_name': chapter_name,
                    'content': content_result["content"]
                })
            else:
                print(f"   ⚠️ 第{j+1}章下载失败：{content_result['error']}")
        
        if downloaded_chapters:
            # 保存文件
            filepath = save_book(book, downloaded_chapters, i)
            print(f"   ✅ 下载 {len(downloaded_chapters)} 章 → {filepath.name[:60]}...")
            success_count += 1
        else:
            print(f"   ❌ 无有效章节")
            failed_books.append({'book': book, 'error': 'No content downloaded'})
    
    # 汇总
    print("\n" + "=" * 60)
    print("📊 下载汇总")
    print("=" * 60)
    print(f"   成功：{success_count} 本")
    print(f"   失败：{len(failed_books)} 本")
    print(f"   输出目录：{OUTPUT_DIR}")
    
    if failed_books:
        print(f"\n⚠️ 失败记录:")
        for fb in failed_books:
            print(f"   - 《{fb['book']['book_name']}》: {fb['error']}")
    
    print("=" * 60)


if __name__ == "__main__":
    main()
