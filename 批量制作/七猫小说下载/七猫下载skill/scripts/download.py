#!/usr/bin/env python3
"""
七猫小说批量下载脚本
从七猫 IAA 分销平台下载小说的免费章节内容

凭证：环境变量 QIMAO_*（推荐在「七猫小说下载」目录放置 .env），勿在 skill.json 中写密钥。
"""
import hashlib
import json
import os
import sys
import time
import uuid
import argparse
from pathlib import Path
from datetime import datetime

import requests

SKILL_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = SKILL_DIR.parent
CONFIG_FILE = SKILL_DIR / "skill.json"

DEFAULT_BASE_URL = "https://new-media-iaa-mapi.qimao.com/mapi/v1"

with open(CONFIG_FILE, "r", encoding="utf-8") as f:
    CONFIG = json.load(f)

DOWNLOAD_CONFIG = CONFIG["config"]["download"]
_cfg_api = CONFIG["config"]["api"]
if not isinstance(_cfg_api, dict):
    _cfg_api = {}

_api_loaded = False
API_CONFIG = {}


def load_dotenv_file(path: Path) -> None:
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k, v = k.strip(), v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


def ensure_api_config() -> None:
    """优先从环境变量读取 QIMAO_*；skill.json 仅作 base_url 等非敏感缺省。"""
    global API_CONFIG, _api_loaded
    if _api_loaded:
        return

    load_dotenv_file(REPO_ROOT / ".env")

    base_url = (os.environ.get("QIMAO_BASE_URL") or _cfg_api.get("base_url") or DEFAULT_BASE_URL).rstrip("/")
    admin = (os.environ.get("QIMAO_ADMIN_ACCOUNT_NAME") or _cfg_api.get("admin_account_name") or "").strip()
    access = (os.environ.get("QIMAO_ACCESS_KEY") or _cfg_api.get("access_key") or "").strip()
    secret = (os.environ.get("QIMAO_SECRET_KEY") or _cfg_api.get("secret_key") or "").strip()

    API_CONFIG.clear()
    API_CONFIG.update(
        {
            "base_url": base_url,
            "admin_account_name": admin,
            "access_key": access,
            "secret_key": secret,
        }
    )

    if not admin or not access or not secret:
        print(
            "缺少七猫 API 凭证。请设置环境变量：\n"
            "  QIMAO_ADMIN_ACCOUNT_NAME、QIMAO_ACCESS_KEY、QIMAO_SECRET_KEY\n"
            f"或在「{REPO_ROOT}/.env」中配置（可复制 .env.example）。\n"
            "勿将密钥写入 skill.json 或提交到 Git。",
            file=sys.stderr,
        )
        sys.exit(1)

    _api_loaded = True


def default_output_dir() -> Path:
    env_out = os.environ.get("QIMAO_DEFAULT_OUTPUT", "").strip()
    if env_out:
        return Path(env_out).expanduser().resolve()
    raw = (CONFIG.get("config") or {}).get("paths") or {}
    d = (raw.get("default_output") or "").strip()
    if d:
        return Path(d).expanduser().resolve()
    return (REPO_ROOT / "output").resolve()


def get_sign(params, secret_key):
    sorted_params = sorted(params.items())
    param_str = "&".join([f"{k}={v}" for k, v in sorted_params])
    sign_str = param_str + secret_key
    return hashlib.md5(sign_str.encode("utf-8")).hexdigest()


def build_url(endpoint, extra_params=None):
    ensure_api_config()
    params = {
        "admin_account_name": API_CONFIG["admin_account_name"],
        "access_key": API_CONFIG["access_key"],
        "random": str(uuid.uuid4()),
        "timestamp": str(int(time.time())),
    }
    if extra_params:
        params.update(extra_params)
    params["sign"] = get_sign(params, API_CONFIG["secret_key"])
    param_str = "&".join([f"{k}={v}" for k, v in params.items()])
    return f"{API_CONFIG['base_url']}{endpoint}?{param_str}"


def get_booklist(page=1, page_size=20):
    url = build_url("/booklist", {"page": str(page), "page_size": str(page_size)})
    try:
        resp = requests.get(url, timeout=DOWNLOAD_CONFIG["timeout"])
        result = resp.json()
        if result.get("code") == 0:
            return result.get("data", {}).get("list", [])
        print(f"❌ 获取书单失败：{result.get('msg')}")
        return []
    except Exception as e:
        print(f"❌ 请求失败：{e}")
        return []


def get_book_info(book_id):
    url = build_url("/book-info", {"book_id": str(book_id)})
    try:
        resp = requests.get(url, timeout=DOWNLOAD_CONFIG["timeout"])
        result = resp.json()
        if result.get("code") == 0:
            return result.get("data", {}).get("book", {})
        return {}
    except (requests.RequestException, ValueError, KeyError):
        return {}


def get_chapter_content(book_id):
    url = build_url("/chapter/free-content", {"book_id": str(book_id)})
    try:
        resp = requests.get(url, timeout=DOWNLOAD_CONFIG["timeout"])
        result = resp.json()
        if result.get("code") == 0:
            return result.get("data", {}).get("list", [])
        return []
    except (requests.RequestException, ValueError, KeyError):
        return []


def clean_html_tags(text):
    import re

    text = re.sub(r"</?p>", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    return text.strip()


def save_book(book_info, chapters, seq, output_dir):
    output_path = Path(output_dir)
    output_path.mkdir(parents=True, exist_ok=True)

    book_name = book_info.get("name", f"书籍_{seq}")
    safe_name = "".join(c for c in book_name if c.isalnum() or c in " -_")
    filename = f"{seq:03d}_{safe_name[:50]}_七猫新书_{datetime.now().strftime('%m%d')}.txt"
    filepath = output_path / filename

    with open(filepath, "w", encoding="utf-8") as f:
        f.write(f"《{book_name}》\n")
        f.write(f"作者：{book_info.get('author', 'Unknown')}\n")
        f.write(f"字数：{book_info.get('word_count', 0)}字\n")
        f.write(f"分类：{book_info.get('category_1', '')} - {book_info.get('category_2', '')}\n")
        f.write(f"书籍 ID: {book_info.get('id')}\n")
        f.write(f"导出时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
        f.write(f"章节数：{len(chapters)} 章\n")
        f.write("=" * 60 + "\n\n")

        for chapter in chapters:
            chapter_num = chapter.get("num", 0)
            content = clean_html_tags(chapter.get("text", ""))

            f.write(f"第{chapter_num}章\n")
            f.write("-" * 40 + "\n")
            f.write(content)
            f.write("\n\n")

    return filepath


def download_novels(books_count=5, chapters_per_book=3, output_dir=None):
    ensure_api_config()
    if output_dir is None:
        output_dir = str(default_output_dir())
    else:
        output_dir = str(Path(output_dir).expanduser().resolve())

    print("=" * 60)
    print("📚 七猫小说批量下载")
    print(f"   日期：{datetime.now().strftime('%Y-%m-%d')}")
    print("=" * 60)

    print("\n📋 第一步：获取书单列表")
    print("-" * 60)
    book_ids = get_booklist(page=1, page_size=books_count)

    if not book_ids:
        print("❌ 没有获取到书籍列表")
        return {"success": False, "error": "Failed to get booklist"}

    print(f"✅ 获取到 {len(book_ids)} 本书")

    print("\n📋 第二步：下载书籍")
    print("-" * 60)
    print(f"将下载 {len(book_ids)} 本书，每本最多 {chapters_per_book} 章")

    success_count = 0
    total_chapters = 0

    for i, book_id in enumerate(book_ids, 1):
        print(f"\n[{i}/{len(book_ids)}] 下载书籍 ID: {book_id}")

        book_info = get_book_info(book_id)
        time.sleep(DOWNLOAD_CONFIG["qps_delay"])

        if not book_info:
            print("   ❌ 获取书籍信息失败")
            continue

        print(f"   书名：《{book_info.get('name')}》")
        print(f"   作者：{book_info.get('author')}")
        print(f"   总字数：{book_info.get('word_count')}字")

        chapters = get_chapter_content(book_id)
        time.sleep(DOWNLOAD_CONFIG["qps_delay"])

        if not chapters:
            print("   ❌ 获取章节内容失败")
            continue

        print(f"   免费章节数：{len(chapters)} 章")

        download_chapters = chapters[:chapters_per_book]

        if len(download_chapters) < chapters_per_book:
            print(f"   ⚠️ 该书只有 {len(chapters)} 章免费章节")

        total_chapters += len(download_chapters)

        filepath = save_book(book_info, download_chapters, i, output_dir)
        print(f"   ✅ 保存：{filepath.name}")
        print(f"   📄 实际下载：{len(download_chapters)} 章")
        success_count += 1

    result = {
        "success": True,
        "books_downloaded": success_count,
        "total_chapters": total_chapters,
        "output_dir": str(output_dir),
    }

    print("\n" + "=" * 60)
    print("📊 下载汇总")
    print("=" * 60)
    print(f"   成功：{success_count} 本")
    print(f"   总章节：{total_chapters} 章")
    print(f"   输出目录：{output_dir}")
    print("=" * 60)

    if success_count > 0:
        print("\n✅ 下载完成！")
        print(f"\n📁 文件位置：{output_dir}")
    else:
        print("\n❌ 下载失败")

    return result


def main():
    ensure_api_config()
    parser = argparse.ArgumentParser(description="七猫小说批量下载")
    parser.add_argument("--books", type=int, default=5, help="下载书籍数量（默认 5）")
    parser.add_argument("--chapters", type=int, default=3, help="每本下载章节数（默认 3）")
    parser.add_argument("--output", type=str, default=None, help="输出目录")
    args = parser.parse_args()

    result = download_novels(
        books_count=args.books,
        chapters_per_book=args.chapters,
        output_dir=args.output,
    )

    print("\n" + "=" * 60)
    print("📋 调用结果")
    print("=" * 60)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
