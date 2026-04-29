#!/usr/bin/env python3
"""
导出指定日期上架的新书元数据（默认今天）
"""
import json
import csv
import os
from pathlib import Path
from datetime import datetime

# ===================== 配置区域 =====================
BASE_DIR = Path(__file__).parent
CACHE_DIR = BASE_DIR / "cache" / "monitor"
OUTPUT_DIR = BASE_DIR.parent / "01_批量生产" / "output"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

# 输入文件
INPUT_FILE = CACHE_DIR / "all_books_cache.json"

# 目标日期（默认今天，可用环境变量 TARGET_DATE 覆盖）
TARGET_DATE = os.environ.get("TARGET_DATE", datetime.now().strftime("%Y-%m-%d"))

# 输出文件
TIMESTAMP = datetime.now().strftime("%Y%m%d_%H%M%S")
OUTPUT_CSV = OUTPUT_DIR / f"tomato_new_books_{TARGET_DATE}_{TIMESTAMP}.csv"
OUTPUT_JSON = OUTPUT_DIR / f"tomato_new_books_{TARGET_DATE}_{TIMESTAMP}.json"

# ==================================================

def load_books():
    """加载所有书籍缓存"""
    with open(INPUT_FILE, 'r', encoding='utf-8') as f:
        return json.load(f)


def filter_today_books(books, target_date):
    """筛选指定日期的书籍"""
    today_books = []
    
    for book_id, book in books.items():
        on_shelf = book.get('on_shelf_time', '')
        if on_shelf == target_date:
            today_books.append(book)
    
    return today_books


def export_csv(books, output_file):
    """导出为 CSV"""
    if not books:
        print("⚠️ 没有数据可导出")
        return
    
    # 定义字段顺序
    fields = [
        'book_id', 'book_name', 'author', 'word_count', 'chapter_amount',
        'genre', 'creation_status', 'permission_status', 'on_shelf_time',
        'latest_update_time', 'category_text', 'first_seen', 'distributors'
    ]
    
    with open(output_file, 'w', encoding='utf-8', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(fields)
        
        for book in books:
            row = []
            for field in fields:
                val = book.get(field, '')
                if isinstance(val, list):
                    val = '、'.join(val)
                elif val is None:
                    val = ''
                row.append(val)
            writer.writerow(row)
    
    print(f"✅ CSV 导出完成：{output_file}")


def export_json(books, output_file):
    """导出为 JSON"""
    with open(output_file, 'w', encoding='utf-8') as f:
        json.dump(books, f, ensure_ascii=False, indent=2)
    print(f"✅ JSON 导出完成：{output_file}")


def print_stats(books):
    """打印统计信息"""
    print(f"\n📊 {TARGET_DATE} 新书统计:")
    print(f"   总数：{len(books)} 本")
    
    # 按分销商分类统计
    dist_count = {}
    for book in books:
        for d in book.get('distributors', []):
            dist_count[d] = dist_count.get(d, 0) + 1
    
    print(f"\n📋 分销商分布:")
    for dist, count in sorted(dist_count.items(), key=lambda x: -x[1]):
        print(f"   {dist}: {count} 本")
    
    # 字数统计
    word_counts = [b.get('word_count', 0) for b in books if b.get('word_count')]
    if word_counts:
        print(f"\n📈 字数统计:")
        print(f"   平均字数：{sum(word_counts) // len(word_counts)}")
        print(f"   最少字数：{min(word_counts)}")
        print(f"   最多字数：{max(word_counts)}")
    
    # 分类统计
    category_count = {}
    for book in books:
        cat = book.get('category_text', '')
        if cat:
            for c in cat.split(','):
                category_count[c.strip()] = category_count.get(c.strip(), 0) + 1
    
    print(f"\n🏷️ 热门标签（Top 10）:")
    for tag, count in sorted(category_count.items(), key=lambda x: -x[1])[:10]:
        print(f"   {tag}: {count} 本")


def main():
    print("=" * 60)
    print(f"📚 导出 {TARGET_DATE} 上架新书元数据")
    print("=" * 60)
    
    # 加载数据
    print("\n📂 加载缓存...")
    books = load_books()
    print(f"   总书籍数：{len(books)}")
    
    # 筛选
    print(f"\n🔍 筛选 {TARGET_DATE} 上架的书籍...")
    today_books = filter_today_books(books, TARGET_DATE)
    print(f"   符合条件的书籍：{len(today_books)} 本")
    
    # 导出
    print("\n📤 导出文件...")
    export_csv(today_books, OUTPUT_CSV)
    export_json(today_books, OUTPUT_JSON)
    
    # 统计
    print_stats(today_books)
    
    # 显示前 20 本
    if today_books:
        print(f"\n📖 新书列表（前 20 本）:")
        for i, book in enumerate(today_books[:20], 1):
            print(f"   {i}. 《{book['book_name']}》- {book['author']} ({book['word_count']}字)")
        if len(today_books) > 20:
            print(f"   ... 还有 {len(today_books) - 20} 本")
    
    print("\n" + "=" * 60)
    print(f"✅ 完成！输出目录：{OUTPUT_DIR}")
    print("=" * 60)


if __name__ == "__main__":
    main()
