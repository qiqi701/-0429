#!/usr/bin/env python3
"""
番茄短篇小说全量监控脚本
- 4 个分销商 × 100 页 = 全量覆盖
- 只记录元数据（不下载内容）
- 对比缓存，识别新书
- 输出实时监控报告

创建日期：2026-04-13
维护者：M-O 🤖
"""
import time
import json
import os
from pathlib import Path
from datetime import datetime
from client import TomatoAPIClient, parse_distributors

# ===================== 配置区域 =====================
BASE_DIR = Path(__file__).parent
CACHE_DIR = BASE_DIR / "cache" / "monitor"
LOGS_DIR = BASE_DIR.parent / "logs"

# 确保目录存在
CACHE_DIR.mkdir(parents=True, exist_ok=True)
LOGS_DIR.mkdir(parents=True, exist_ok=True)

API_CLIENT = TomatoAPIClient.from_env(BASE_DIR, timeout=10)
API_DISTRIBUTORS = parse_distributors(os.environ.get("TOMATO_DISTRIBUTORS", ""))

# 监控配置
MONITOR_CONFIG = {
    "pages_per_dist": 100,    # 每个分销商检索 100 页
    "page_size": 100,         # 每页 100 本
    "qps_limit": 1,           # QPS 限制
}


class ShortStoryMonitor:
    """短篇小说全量监控器"""
    
    def __init__(self):
        # 加载缓存
        self.previous_books = self.load_cache("all_books_cache.json")
        self.book_index = self.load_cache("book_index.json")
        
    def load_cache(self, filename):
        """加载缓存"""
        cache_file = CACHE_DIR / filename
        if cache_file.exists():
            with open(cache_file, 'r', encoding='utf-8') as f:
                return json.load(f)
        return {}
    
    def save_cache(self, filename, data):
        """保存缓存"""
        cache_file = CACHE_DIR / filename
        with open(cache_file, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    def save_live_progress(self, current_books, scanned_pages, total_pages, total_scanned, finished=False):
        """扫描进行中增量写缓存，方便前端边扫边展示。"""
        merged_books = dict(self.previous_books)
        merged_books.update(current_books)
        self.save_cache("all_books_cache.json", merged_books)
        self.save_cache("book_index.json", {
            "last_scan": datetime.now().isoformat(),
            "total_books": len(merged_books),
            "scan_progress": {
                "scannedPages": scanned_pages,
                "totalPages": total_pages,
                "scannedCount": total_scanned,
                "matchedCount": len(current_books),
                "writtenCount": len(current_books),
                "finished": finished,
                "updatedAt": datetime.now().isoformat(),
            }
        })
    
    def get_book_list(self, distributor_id, page_index=0, page_size=100):
        """获取小说列表"""
        try:
            result = API_CLIENT.get(
                "content/book/list/v1/",
                {
                    "page_index": page_index,
                    "page_size": min(page_size, 100),
                },
                distributor_id=distributor_id,
                timeout=10,
            )
            
            if result.get("code") == 200:
                return {
                    "success": True,
                    "books": result.get("data", []),
                    "total": result.get("total", 0)
                }
            else:
                return {
                    "success": False,
                    "error": result.get("message", "Unknown error"),
                    "code": result.get("code")
                }
        except Exception as e:
            return {
                "success": False,
                "error": str(e)
            }
    
    def is_valid_short_story(self, book_info):
        """
        判断是否符合番茄官方短篇标准（根据柒柒提供的官方定义）
        
        官方 4 条标准：
        1. 字数：6000-30000 字
        2. 状态：一次性完本（无连载）
        3. 标记：带有短故事/短篇标签
        4. 发布时间：今日 00:00-24:00 内发布
        """
        word_count = book_info.get("word_count", 0)
        creation_status = book_info.get("creation_status", 1)
        genre = book_info.get("genre", 0)
        permission_status = book_info.get("permission_status", 0)
        on_shelf_time = book_info.get("on_shelf_time", "")  # 即 publish_time
        
        # 1. 体裁：短故事 (genre=8) ← 官方"短篇标记"
        if genre != 8:
            return False
        
        # 2. 状态：已完结 (creation_status=0) ← 官方"一次性完本"
        if creation_status != 0:
            return False
        
        # 3. 字数：6000-30000 字 ← 官方标准
        if word_count < 6000 or word_count > 30000:
            return False
        
        # 4. 权限：已授权 (permission_status=4) ← 可推广
        if permission_status != 4:
            return False
        
        return True
    
    def is_today_new(self, book_info):
        """
        判断是否今日上新（根据柒柒提供的官方方法）
        
        官方判断：publish_time >= 今天 00:00:00
        当前 API 字段：on_shelf_time（即 publish_time）
        """
        today_start = datetime.now().replace(hour=0, minute=0, second=0)
        
        # 获取发布时间（on_shelf_time 即 publish_time）
        publish_time_str = book_info.get("on_shelf_time", "")
        
        if not publish_time_str:
            return False
        
        try:
            # 解析日期（格式：2026-04-13）
            publish_date = datetime.strptime(publish_time_str[:10], '%Y-%m-%d')
            return publish_date >= today_start
        except Exception as e:
            # 解析失败，不认为是今日上新
            return False
    
    def scan_all_distributors(self):
        """扫描所有分销商（100 页全量）"""
        print("=" * 80)
        print("🔍 开始全量扫描番茄短篇小说库")
        print("=" * 80)
        print()
        
        start_time = time.time()
        all_books = {}  # book_id -> book_info
        total_scanned = 0
        total_short = 0
        total_pages = len(API_DISTRIBUTORS) * MONITOR_CONFIG["pages_per_dist"]
        scanned_pages = 0
        last_saved_short_count = -1

        self.save_live_progress(
            all_books,
            scanned_pages=0,
            total_pages=total_pages,
            total_scanned=0,
            finished=False,
        )

        for dist_idx, dist in enumerate(API_DISTRIBUTORS, 1):
            dist_id = dist["distributor_id"]
            dist_name = dist["name"]
            
            print(f"[{dist_idx}/4] {dist_name}")
            print("-" * 60)
            
            dist_short_count = 0
            
            for page in range(MONITOR_CONFIG["pages_per_dist"]):
                result = self.get_book_list(
                    dist_id, 
                    page_index=page, 
                    page_size=MONITOR_CONFIG["page_size"]
                )
                scanned_pages += 1
                
                if not result["success"]:
                    print(f"   第{page}页失败：{result['error']}")
                    self.save_live_progress(
                        all_books,
                        scanned_pages=scanned_pages,
                        total_pages=total_pages,
                        total_scanned=total_scanned,
                        finished=False,
                    )
                    print(f"[进度] 已扫 {scanned_pages}/{total_pages} 页，命中 {len(all_books)} 本，已写入 {len(all_books)} 本，当前：{dist_name} 第{page+1}页失败")
                    break
                
                books = result["books"]
                total_scanned += len(books)
                
                # 处理每本书
                for book in books:
                    book_id = book["book_info"]["book_id"]
                    book_info = book["book_info"]
                    
                    # 只记录符合番茄标准的短篇
                    if self.is_valid_short_story(book_info):
                        dist_short_count += 1
                        
                        # 去重（同一本书可能在多个分销商）
                        if book_id not in all_books:
                            all_books[book_id] = {
                                "book_id": book_id,
                                "book_name": book_info["book_name"],
                                "author": book_info.get("author", ""),
                                "word_count": book_info.get("word_count", 0),
                                "chapter_amount": book_info.get("chapter_amount", 0),
                                "creation_status": book_info.get("creation_status", 1),
                                "genre": book_info.get("genre", 0),
                                "permission_status": book_info.get("permission_status", 0),
                                "on_shelf_time": book_info.get("on_shelf_time", ""),
                                "latest_update_time": book_info.get("latest_update_time", ""),
                                "category_text": book_info.get("category_text", ""),
                                "first_seen": datetime.now().isoformat(),
                                "distributors": [dist_name]
                            }
                        else:
                            # 已存在，添加分销商
                            if dist_name not in all_books[book_id]["distributors"]:
                                all_books[book_id]["distributors"].append(dist_name)

                should_flush_cache = len(all_books) != last_saved_short_count or (page + 1) % 5 == 0 or scanned_pages == total_pages
                if should_flush_cache:
                    self.save_live_progress(
                        all_books,
                        scanned_pages=scanned_pages,
                        total_pages=total_pages,
                        total_scanned=total_scanned,
                        finished=False,
                    )
                    last_saved_short_count = len(all_books)

                print(
                    f"[进度] 已扫 {scanned_pages}/{total_pages} 页，命中 {len(all_books)} 本，已写入 {len(all_books)} 本，"
                    f"当前：{dist_name} 第{page+1}页"
                )
                
                # QPS 限制
                time.sleep(1 / MONITOR_CONFIG["qps_limit"])
            
            total_short += dist_short_count
            print(f"   ✅ 完成！短篇 {dist_short_count} 本")
            print()
        
        elapsed = time.time() - start_time
        
        print("=" * 80)
        print("📊 扫描汇总")
        print("=" * 80)
        print(f"总检索：{total_scanned:,} 本")
        print(f"符合番茄标准：{len(all_books):,} 本")
        print(f"耗时：{elapsed:.1f}秒 ({elapsed/60:.1f}分钟)")
        print()

        self.save_live_progress(
            all_books,
            scanned_pages=scanned_pages,
            total_pages=total_pages,
            total_scanned=total_scanned,
            finished=True,
        )
        
        return all_books
    
    def compare_with_previous(self, current_books):
        """与上次对比，识别新书"""
        previous_ids = set(self.previous_books.keys())
        current_ids = set(current_books.keys())
        
        # 新书
        new_book_ids = current_ids - previous_ids
        new_books = {book_id: current_books[book_id] for book_id in new_book_ids}
        
        # 消失的书（理论上不应该）
        removed_ids = previous_ids - current_ids
        
        return new_books, removed_ids
    
    def generate_report(self, new_books, removed_ids, all_books):
        """
        生成监控报告（使用官方方法判断今日上新）
        
        官方判断：publish_time >= 今天 00:00:00
        """
        report_time = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        today = datetime.now().strftime('%Y-%m-%d')
        
        # 使用官方方法筛选今日上新
        today_new_books = []
        cache_new_books = []  # 缓存对比发现的新书
        
        for book_id, book_info in new_books.items():
            book_data = {
                "book_id": book_id,
                "book_name": book_info["book_name"],
                "author": book_info["author"],
                "word_count": book_info["word_count"],
                "on_shelf_time": book_info["on_shelf_time"],
                "latest_update_time": book_info["latest_update_time"],
                "distributors": book_info["distributors"]
            }
            
            # 官方方法判断：publish_time >= 今天
            if self.is_today_new(book_info):
                today_new_books.append(book_data)
            
            # 缓存对比发现的新书
            cache_new_books.append(book_data)
        
        report = {
            "scan_time": report_time,
            "total_books": len(all_books),
            "today_new_count": len(today_new_books),  # 官方方法：今日上新
            "cache_new_count": len(cache_new_books),  # 缓存对比：新书
            "new_books_count": len(today_new_books),  # 优先使用官方方法
            "removed_books_count": len(removed_ids),
            "new_books": today_new_books,  # 优先输出今日上新
            "cache_new_books": cache_new_books  # 缓存对比的新书（备用）
        }
        
        # 按上架时间排序（官方方法）
        report["new_books"].sort(key=lambda x: x["on_shelf_time"], reverse=True)
        
        # 保存报告
        report_file = LOGS_DIR / f"monitor_report_{datetime.now().strftime('%Y%m%d_%H%M%S')}.json"
        with open(report_file, 'w', encoding='utf-8') as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        
        return report
    
    def print_report(self, report):
        """打印报告"""
        print("=" * 80)
        print("📋 实时监控报告")
        print("=" * 80)
        print(f"扫描时间：{report['scan_time']}")
        print(f"总量：{report['total_books']:,} 本")
        print(f"新增：{report['new_books_count']} 本")
        print(f"消失：{report['removed_books_count']} 本")
        print()
        
        if report["new_books"]:
            print("🆕 新增短篇小说（前 20 本）：")
            print("-" * 80)
            for i, book in enumerate(report["new_books"][:20], 1):
                print(f"{i:2d}. 《{book['book_name']}》")
                print(f"    作者：{book['author']} | {book['word_count']:,}字")
                print(f"    上架：{book['on_shelf_time']} | 更新：{book['latest_update_time']}")
                print(f"    分销商：{', '.join(book['distributors'])}")
                print()
            
            if len(report["new_books"]) > 20:
                print(f"... 还有 {len(report['new_books']) - 20} 本")
        else:
            print("✅ 无新增短篇小说")
        
        print()
        print("=" * 80)
    
    def run(self):
        """执行监控"""
        # 1. 全量扫描
        current_books = self.scan_all_distributors()
        
        # 2. 对比
        new_books, removed_ids = self.compare_with_previous(current_books)
        
        # 3. 生成报告
        report = self.generate_report(new_books, removed_ids, current_books)
        
        # 4. 打印报告
        self.print_report(report)
        
        # 5. 保存缓存
        self.save_cache("all_books_cache.json", current_books)
        self.save_cache("book_index.json", {
            "last_scan": datetime.now().isoformat(),
            "total_books": len(current_books)
        })
        
        print("✅ 缓存已更新")
        print(f"📁 报告保存：{LOGS_DIR / 'monitor_report_*.json'}")
        
        return report


def main():
    """主函数"""
    monitor = ShortStoryMonitor()
    monitor.run()


if __name__ == "__main__":
    main()
