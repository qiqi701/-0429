#!/usr/bin/env python3
"""
导出 4 个分销商的元数据
"""
import json
import csv
from pathlib import Path
from datetime import datetime

# ===================== 配置区域 =====================
BASE_DIR = Path(__file__).parent
CACHE_DIR = BASE_DIR / "cache" / "monitor"
OUTPUT_DIR = BASE_DIR.parent / "01_批量生产" / "output"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

# 输入文件
INPUT_FILE = CACHE_DIR / "all_books_cache.json"

# 目标日期（今天）
TARGET_DATE = datetime.now().strftime("%Y-%m-%d")

# 输出文件
TIMESTAMP = datetime.now().strftime("%Y%m%d_%H%M%S")
OUTPUT_CSV = OUTPUT_DIR / f"all_distributors_{TARGET_DATE}_{TIMESTAMP}.csv"
OUTPUT_JSON = OUTPUT_DIR / f"all_distributors_{TARGET_DATE}_{TIMESTAMP}.json"

# ==================================================

def load_books():
    """加载所有书籍缓存"""
    with open(INPUT_FILE, 'r', encoding='utf-8') as f:
        return json.load(f)


def export_all_books(books, output_csv, output_json):
    """导出全部书籍"""
    book_list = list(books.values())
    
    # 导出 JSON
    with open(output_json, 'w', encoding='utf-8') as f:
        json.dump(book_list, f, ensure_ascii=False, indent=2)
    print(f"✅ JSON 导出完成：{output_json}")
    
    # 导出 CSV
    fields = [
        'book_id', 'book_name', 'author', 'word_count', 'chapter_amount',
        'genre', 'creation_status', 'permission_status', 'on_shelf_time',
        'latest_update_time', 'category_text', 'first_seen', 'distributors'
    ]
    
    with open(output_csv, 'w', encoding='utf-8', newline='') as f:
        writer = csv.writer(f)
        writer.writerow(fields)
        
        for book in book_list:
            row = []
            for field in fields:
                val = book.get(field, '')
                if isinstance(val, list):
                    val = '、'.join(val)
                elif val is None:
                    val = ''
                row.append(val)
            writer.writerow(row)
    
    print(f"✅ CSV 导出完成：{output_csv}")
    return book_list


def print_stats(books):
    """打印统计信息"""
    print(f"\n📊 全量数据统计:")
    print(f"   总数：{len(books)} 本")
    
    # 按分销商分类统计
    dist_count = {}
    for book in books:
        for d in book.get('distributors', []):
            dist_count[d] = dist_count.get(d, 0) + 1
    
    print(f"\n📋 4 个分销商分布:")
    for dist, count in sorted(dist_count.items(), key=lambda x: -x[1]):
        print(f"   {dist}: {count} 本")
    
    # 字数统计
    word_counts = [b.get('word_count', 0) for b in books if b.get('word_count')]
    if word_counts:
        print(f"\n📈 字数统计:")
        print(f"   平均字数：{sum(word_counts) // len(word_counts)}")
        print(f"   最少字数：{min(word_counts)}")
        print(f"   最多字数：{max(word_counts)}")


def main():
    print("=" * 60)
    print(f"📚 导出 4 个分销商元数据")
    print(f"   日期：{TARGET_DATE}")
    print("=" * 60)
    
    # 加载数据
    print("\n📂 加载缓存...")
    books = load_books()
    print(f"   总书籍数：{len(books)}")
    
    # 导出
    print("\n📤 导出文件...")
    book_list = export_all_books(books, OUTPUT_CSV, OUTPUT_JSON)
    
    # 统计
    print_stats(book_list)
    
    print("\n" + "=" * 60)
    print(f"✅ 完成！输出目录：{OUTPUT_DIR}")
    print("=" * 60)


if __name__ == "__main__":
    main()
