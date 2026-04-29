#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""
将全量 CSV 转为“今日上架 + 13000字以上 + 按字数降序”的分析表。
"""

import argparse
import csv
from datetime import datetime
from pathlib import Path

DEFAULT_AUTHOR_WHITELIST = {
    "一恒秋月", "雄云壮志", "两只松鼠", "爱吃明前茶的范平", "春春爱写作", "打着手电撰稿的灯下人", "登封孤雪", "磐昆",
    "仙女爱美", "丰当秀可拉", "番茄萱萱", "阿宝故事汇", "兰亭的探戈队", "舒舒爱提毛笔熬夜写作", "浅月寻安",
    "心语晚风", "惜红衣", "写作的布鲁斯", "青提铃兰", "笨三鸟", "晓美短文", "干饭写文两手抓", "番茄小爆浆",
    "宗程儿", "萍萍爱写作", "华哥qqy", "糖心番茄爱蜂蜜", "甜甜的番茄酱", "范海辛的故事", "呵呵", "木宿",
    "爱吃冰糖葫芦的枝枝", "花生糖08", "似季", "圆圆提笔抚知己", "朵优要日更", "剑舞凌霜", "缓缓提笔写作",
    "青阳道的碧蓝之牙", "豌豆提笔写三千", "少年撰稿的萱萱", "兰亭儿", "小唐爱写作", "骆Sir", "七七八八不要九吖",
    "番茄酱爆小西红柿", "字间有风", "汪汪爱写作", "巷子里的鸟", "西红柿炖剧情", "黄油蛋炒饭", "抽刀切水水不流",
    "屋顶一只猫", "脑洞不打烊", "纸墨余温", "三三", "庆庆熬夜写作", "鬼画妖", "茉莉冰茶奶噗", "仙仙爱写作",
    "鹤鸣霜", "窝是擒屎皇", "红红的奇妙冒险", "林柠", "雨雨爱写作丫", "初见云山", "快乐加载中的小番茄",
    "茕茕孑孓立", "花城的宋维康", "拟笔不可", "番茄加载中", "日月照天下", "终末世纪", "心心xiny", "野生菌罐头",
    "陈林华22", "京城第一爆款王", "番茄爱找鸡蛋玩", "她似蜜糖", "年年", "土木堡的郭老将军", "半城写作", "番茄家的小土豆",
    "给口饭吃吧", "我幸之助", "零零落落的夕晖", "川贝枇杷膏", "幺九千岁", "奶盖泡着小月亮", "Zcj", "南祥",
    "敏敏爱作", "西红柿不南不难", "轻墨绘君颜", "橙七", "番茄番茄爱辣椒", "熬夜赶稿小困包", "肖一知", "元气番茄崽崽",
    "青瓦上的雪", "七柒塂", "哪有回头路", "叨叨爱写作", "瓦特部署", "软风吟梦", "古韵华夏风", "番茄爱上提子",
    "永夜", "众享云霄", "烛影无痕", "松风提笔书千章", "翊宝宝宝", "风原呀", "北狗", "花梅", "串串不吃甜甜圈",
    "番茄沾薯条", "随风而去飞翔", "柳轻胭", "最帅男爵",
}

def build_analysis_table(
    input_csv,
    output_csv=None,
    target_date=None,
    min_word_count=13000,
    top_n=None,
    author_whitelist=None,
    fill_with_others=False,
):
    input_path = Path(input_csv)
    if not input_path.exists():
        raise FileNotFoundError(f"输入文件不存在: {input_path}")

    if not target_date:
        target_date = datetime.now().strftime("%Y-%m-%d")

    keep_fields = [
        "book_id",
        "book_name",
        "author",
        "word_count",
        "chapter_amount",
        "on_shelf_time",
        "category_text",
        "first_seen",
        "distributors",
    ]

    if not output_csv:
        output_path = input_path.with_name(
            f"analysis_today_{target_date}_over{min_word_count}.csv"
        )
    else:
        output_path = Path(output_csv)

    rows = []
    whitelist_rows = []
    other_rows = []
    with input_path.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        missing = [c for c in keep_fields if c not in (reader.fieldnames or [])]
        if missing:
            raise ValueError(f"输入 CSV 缺少字段: {missing}")

        for row in reader:
            on_shelf_time = (row.get("on_shelf_time") or "").strip()
            if on_shelf_time != target_date:
                continue

            author = (row.get("author") or "").strip()
            try:
                word_count = int((row.get("word_count") or "0").strip())
                chapter_amount = int((row.get("chapter_amount") or "0").strip())
            except ValueError:
                continue

            if word_count < min_word_count:
                continue

            item = {
                "book_id": (row.get("book_id") or "").strip(),
                "book_name": (row.get("book_name") or "").strip(),
                "author": author,
                "word_count": word_count,
                "chapter_amount": chapter_amount,
                "on_shelf_time": on_shelf_time,
                "category_text": (row.get("category_text") or "").strip(),
                "first_seen": (row.get("first_seen") or "").strip(),
                "distributors": (row.get("distributors") or "").strip(),
            }

            if author_whitelist:
                if author in author_whitelist:
                    whitelist_rows.append(item)
                else:
                    other_rows.append(item)
            else:
                rows.append(item)

    if author_whitelist:
        whitelist_rows.sort(key=lambda x: x["word_count"], reverse=True)
        other_rows.sort(key=lambda x: x["word_count"], reverse=True)

        if top_n is None:
            rows = whitelist_rows if not fill_with_others else whitelist_rows + other_rows
        else:
            rows = whitelist_rows[:top_n]
            if fill_with_others and len(rows) < top_n:
                rows.extend(other_rows[: top_n - len(rows)])
    else:
        rows.sort(key=lambda x: x["word_count"], reverse=True)
        if top_n is not None:
            rows = rows[:top_n]

    with output_path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=keep_fields)
        writer.writeheader()
        writer.writerows(rows)

    print(f"输入文件: {input_path}")
    print(f"目标日期: {target_date}")
    print(f"最小字数: {min_word_count}")
    if author_whitelist:
        print(f"作者白名单: {len(author_whitelist)} 人")
        print(f"白名单命中: {len(whitelist_rows)} 条")
        if fill_with_others:
            print(f"其他作者补位: {max(0, len(rows) - min(len(whitelist_rows), len(rows)))} 条")
    if top_n is not None:
        print(f"Top N: {top_n}")
    print(f"输出文件: {output_path}")
    print(f"结果条数: {len(rows)}")
    return output_path, len(rows)


def main():
    parser = argparse.ArgumentParser(description="生成今日13000字以上分析表")
    parser.add_argument("--input-csv", required=True, help="输入 CSV 路径")
    parser.add_argument("--output-csv", default=None, help="输出 CSV 路径（可选）")
    parser.add_argument("--target-date", default=None, help="目标日期 YYYY-MM-DD（默认今天）")
    parser.add_argument("--min-word-count", type=int, default=13000, help="最低字数阈值")
    parser.add_argument("--top-n", type=int, default=None, help="只保留前 N 条（按字数降序）")
    parser.add_argument(
        "--use-default-authors",
        action="store_true",
        help="启用内置作者白名单过滤",
    )
    parser.add_argument(
        "--fill-with-others",
        action="store_true",
        help="白名单不足时，用其他作者补齐到 top-n",
    )
    args = parser.parse_args()

    build_analysis_table(
        input_csv=args.input_csv,
        output_csv=args.output_csv,
        target_date=args.target_date,
        min_word_count=args.min_word_count,
        top_n=args.top_n,
        author_whitelist=DEFAULT_AUTHOR_WHITELIST if args.use_default_authors else None,
        fill_with_others=args.fill_with_others,
    )


if __name__ == "__main__":
    main()
