#!/usr/bin/env python3
"""
每日全量扫描任务
- 执行 3 次全量扫描
- 整合 3 次结果，取并集获得最全数据
- 导出元数据到本地
"""
import subprocess
import json
import os
import shutil
from pathlib import Path
from datetime import datetime

# ===================== 配置区域 =====================
BASE_DIR = Path(__file__).parent
LOGS_DIR = BASE_DIR.parent / "logs"
OUTPUT_DIR = BASE_DIR.parent / "01_批量生产" / "output"
CACHE_DIR = BASE_DIR / "cache" / "monitor"

LOGS_DIR.mkdir(parents=True, exist_ok=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
CACHE_DIR.mkdir(parents=True, exist_ok=True)

# 扫描脚本路径
SCAN_SCRIPT = BASE_DIR / "short_story_monitor.py"

# ==================================================

def run_scan(scan_num):
    """执行一次全量扫描"""
    # 备份当前缓存
    cache_file = CACHE_DIR / "all_books_cache.json"
    backup_file = CACHE_DIR / f"scan_{scan_num}_cache_backup.json"
    
    if cache_file.exists():
        shutil.copy2(cache_file, backup_file)
    
    result = subprocess.run(
        ["python3", str(SCAN_SCRIPT)],
        capture_output=True,
        text=True,
        timeout=1800  # 30 分钟超时
    )
    
    # 读取扫描后的缓存
    book_count = 0
    if cache_file.exists():
        with open(cache_file, 'r', encoding='utf-8') as f:
            data = json.load(f)
            book_count = len(data)
    
    return {
        "success": result.returncode == 0,
        "book_count": book_count,
        "cache_file": str(cache_file),
        "backup_file": str(backup_file),
        "stdout": result.stdout,
        "stderr": result.stderr
    }


def merge_scan_results(backup_files):
    """整合多次扫描结果，取并集"""
    merged_books = {}
    
    for backup_file in backup_files:
        if not os.path.exists(backup_file):
            continue
        
        with open(backup_file, 'r', encoding='utf-8') as f:
            books = json.load(f)
            for book_id, book in books.items():
                if book_id not in merged_books:
                    merged_books[book_id] = book
                else:
                    # 如果已存在，保留信息更完整的版本
                    existing = merged_books[book_id]
                    # 比较 distributors 数量，保留更多的
                    existing_dists = len(existing.get('distributors', []))
                    new_dists = len(book.get('distributors', []))
                    if new_dists > existing_dists:
                        merged_books[book_id] = book
    
    return merged_books


def export_metadata():
    """导出元数据"""
    export_script = BASE_DIR / "export_today_books.py"
    if export_script.exists():
        result = subprocess.run(
            ["python3", str(export_script)],
            capture_output=True,
            text=True,
            timeout=300
        )
        return {
            "success": result.returncode == 0,
            "stdout": result.stdout,
            "stderr": result.stderr
        }
    return {"success": False, "error": "导出脚本不存在"}


def main():
    print("=" * 60)
    print(f"🔄 每日全量扫描任务（整合模式）")
    print(f"开始时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 60)
    
    scan_results = []
    backup_files = []
    
    # 执行 3 次扫描
    for i in range(3):
        print(f"\n[{i+1}/3] 开始第 {i+1} 次全量扫描...")
        result = run_scan(i + 1)
        
        scan_results.append({
            "scan_num": i + 1,
            "success": result["success"],
            "book_count": result["book_count"],
            "time": datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        })
        
        if result["success"]:
            backup_files.append(result["backup_file"])
            print(f"   ✅ 扫描成功")
            print(f"   📚 书籍数量：{result['book_count']} 本")
            print(f"   💾 缓存备份：{result['backup_file']}")
        else:
            print(f"   ❌ 扫描失败：{result['stderr'][-300:]}")
    
    # 整合 3 次扫描结果
    print(f"\n🔀 整合 3 次扫描结果...")
    merged_books = merge_scan_results(backup_files)
    merged_count = len(merged_books)
    
    print(f"   📊 整合后书籍总数：{merged_count} 本")
    
    # 比较每次扫描的数据量
    print(f"\n📈 扫描对比:")
    for sr in scan_results:
        status = "✅" if sr["success"] else "❌"
        print(f"   第{sr['scan_num']}次：{status} {sr['book_count']} 本")
    print(f"   整合后：📚 {merged_count} 本 (增加 {merged_count - max([s['book_count'] for s in scan_results])} 本)")
    
    # 保存整合后的缓存
    final_cache = CACHE_DIR / "all_books_cache.json"
    with open(final_cache, 'w', encoding='utf-8') as f:
        json.dump(merged_books, f, ensure_ascii=False, indent=2)
    print(f"\n💾 整合缓存已保存：{final_cache}")
    
    # 导出元数据
    print(f"\n📤 开始导出元数据...")
    export_result = export_metadata()
    
    if export_result["success"]:
        print(f"   ✅ 导出成功!")
        print(f"   {export_result['stdout'][-1000:]}")
    else:
        print(f"   ❌ 导出失败：{export_result.get('error', 'Unknown error')}")
    
    # 保存任务日志
    log_file = LOGS_DIR / f"daily_scan_log_{datetime.now().strftime('%Y%m%d')}.json"
    with open(log_file, 'w', encoding='utf-8') as f:
        json.dump({
            "task_time": datetime.now().isoformat(),
            "scan_results": scan_results,
            "merged_count": merged_count,
            "export_success": export_result["success"]
        }, f, ensure_ascii=False, indent=2)
    
    print(f"\n📁 日志已保存：{log_file}")
    print("\n" + "=" * 60)
    print("✅ 每日全量扫描任务完成!")
    print(f"📚 最终数据：{merged_count} 本")
    print("=" * 60)


if __name__ == "__main__":
    main()
