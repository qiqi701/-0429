# PRD：番茄小说开放 API 下载与监控流程

## 文档控制

| 项目 | 内容 |
|------|------|
| 文档版本 | v1.1 |
| 变更说明 | v1.1：下载 txt 输出目录与 `模板制作/素材库/小说` 对齐 |
| 状态 | 与代码同步（实现基线：`生产系统/`） |
| 范围 | 短篇小说 **元数据监控**、**缓存**、**章节拉取与落盘**、**导出与分析**；不含下游视频渲染 |
| 代码根目录 | `批量制作/番茄小说下载/生产系统/` |

---

## 1. 背景与目标

### 1.1 背景

批量生产链路需要从 **番茄开放平台（小说分销/开放 API）** 稳定获取 **短篇小说** 的书目与正文，供后续模板视频使用。本仓库已实现一套 **Python 命令行流程**：先 **全量扫描** 建立可推广短篇库，再按策略 **下载章节** 并输出到 **`批量制作/模板制作/素材库/小说/`**（与 `batch_sop_v2.py` 的 `NOVEL_DIR` 一致）。

### 1.2 目标

1. **监控**：在多分销商维度上覆盖书单，只保留符合「番茄短篇」业务规则的书，并维护本地缓存。  
2. **发现**：识别 **今日上架** 新书，并可选输出报表。  
3. **下载**：按任务配置拉取 **章节列表 + 章节正文**，写入 UTF-8 文本文件，带统一头信息（书名、作者、BookID 等）。  
4. **分析**：基于导出 CSV 生成「今日 + 字数阈值 + 排序/白名单」分析表，支撑运营选书。

### 1.3 非目标

- 非官方爬虫抓取网页；一律以 **开放 API** 为准。  
- 不在本文档定义视频参数与成片规则（见仓库其他目录）。

---

## 2. 术语与角色

| 术语 | 含义 |
|------|------|
| 分销商 | `distributor_id`，API 请求作用域；可多分销商轮询以扩大覆盖面。 |
| 短篇（脚本内 valid） | 满足 `short_story_monitor.is_valid_short_story` 的体裁与字数等条件（见 §5）。 |
| 缓存 | `cache/monitor/all_books_cache.json`，以 `book_id` 为键的元数据全集。 |
| 今日新书 | `on_shelf_time` 等于目标日期（通常为当天）的书，用于下载与导出筛选。 |

---

## 3. 总体架构与数据流

```text
                    ┌─────────────────────────────────────┐
                    │  TomatoAPIClient (client.py)        │
                    │  GET + header-ts + header-sign(MD5) │
                    └─────────────────┬───────────────────┘
                                      │
     ┌────────────────────────────────┼────────────────────────────────┐
     ▼                                ▼                                ▼
short_story_monitor.py      daily_full_scan.py                 download_*.py
（全量扫 list API）         （3 次扫描 + 合并 + 调导出）      （chapter_list +
     │                                │                         chapter_detail）
     ▼                                ▼                                ▼
all_books_cache.json         合并后写回 cache              模板制作/素材库/小说/
     │                         + export_today_books                *.txt
     ▼                                ▼
monitor_report_*.json        tomato_new_books_*.csv/json
（logs）                     （01_批量生产/output）
                                   │
                                   ▼
                          make_analysis_table.py
                          → analysis_today_*_over13000.csv
```

### 3.1 依赖关系（执行顺序）

1. 首次或日常更新缓存：运行 **`short_story_monitor.py`**（或 **`daily_full_scan.py`** 封装的三次扫描流程）。  
2. 下载脚本 **`download_30_today.py` / `download_top20_over13k.py`** 依赖 **`all_books_cache.json`** 中已有今日数据。  
3. **`export_today_books.py`** 依赖缓存；可用环境变量 **`TARGET_DATE`** 指定日期。  
4. **`make_analysis_table.py`** 依赖 **已导出的 CSV**（由 export 生成或等价字段）。

---

## 4. API 与鉴权（实现摘要）

### 4.1 配置来源

- 运行时从 `生产系统/.env` 注入环境变量（若已存在则不全覆盖）。  
- 主要变量（名称以代码为准）：`TOMATO_API_URL`、`TOMATO_SECRET_KEY`、`TOMATO_DISTRIBUTOR_ID`、`TOMATO_DISTRIBUTORS`（可选，格式 `id:名称,id:名称`）。

**安全要求**：密钥禁止写入 PRD 正文；生产环境仅用 `.env` 或密钥管理系统；代码库中的默认值应视为示例，上线前必须轮换。

### 4.2 请求形态

- Base URL：可配置，路径形如 `{api_url}/content/...`。  
- 查询参数含 `distributor_id`、`ts` 及业务参数；请求头含 `header-ts`、`header-sign`。  
- **签名**：对 `params` 按 key 排序后拼接值，再与 `distributor_id`、`secret_key`、`ts` 组合做 **MD5**（见 `TomatoAPIClient.sign`）。

### 4.3 已使用的接口

| 用途 | 路径（endpoint） | 说明 |
|------|------------------|------|
| 书单分页 | `content/book/list/v1/` | `page_index`、`page_size`（≤100） |
| 章节列表 | `content/chapter_list/v1/` | `book_id` |
| 章节正文 | `content/chapter_detail/v1/` | `book_id`、`chapter_id` |

响应成功码脚本侧以 **`code == 200`** 为准；错误信息取自 `message` / `msg` 等字段。

---

## 5. 业务规则：短篇小说筛选

脚本 `short_story_monitor.py` 中 **`is_valid_short_story`** 定义「进入缓存的短篇」需同时满足（与内部标注的「官方短篇」条件对齐，若平台规则变更需同步改代码）：

| # | 条件 | 字段/逻辑 |
|---|------|-----------|
| 1 | 体裁为短故事 | `genre == 8` |
| 2 | 已完结 | `creation_status == 0` |
| 3 | 字数区间 | `6000 ≤ word_count ≤ 30000` |
| 4 | 可推广授权 | `permission_status == 4` |

多分销商出现同一 `book_id` 时，合并 **`distributors`** 列表去重。

### 5.1 「今日上新」判定

- **`is_today_new`**：`on_shelf_time` 日期字符串（取前 10 位 `YYYY-MM-DD`）解析后 **≥ 当天 0 点**（实现上为发布日等于今天或与今日比较，以脚本为准）。  
- 监控报告中的「新书」列表优先使用 **今日上架** 子集；同时保留缓存 diff 结果备查。

---

## 6. 模块说明

### 6.1 `client.py` — API 客户端

- 封装 `get(endpoint, params, distributor_id)`、环境加载、默认分销商。  
- 超时：监控脚本中多为 10s，下载脚本 30s（可在实例化处调整）。

### 6.2 `short_story_monitor.py` — 全量监控

- **扫描范围**：`TOMATO_DISTRIBUTORS` 中每个分销商 × **最多 100 页** × 每页 **100 本**；页间 **QPS 限制**（默认每请求间隔 1s 量级）。  
- **输出**：更新 `all_books_cache.json`、`book_index.json`；在 `logs/` 写 `monitor_report_时间戳.json`；控制台打印汇总与前 20 本新书。  
- **对比**：与上一轮 `all_books_cache` 比较得到新增 book_id，再结合「今日」规则出报告。

### 6.3 `daily_full_scan.py` — 每日三次扫描与合并

- 连续执行 **3 次** `short_story_monitor.py` 子进程，每次前备份当前缓存。  
- **`merge_scan_results`**：对 3 份备份取 **book_id 并集**；若重复，保留 **分销商数量更多** 的一条。  
- 合并结果写回 **`all_books_cache.json`**，并调用 **`export_today_books.py`** 导出当日元数据。  
- 子进程超时 **30 分钟**；任务摘要写入 `logs/daily_scan_log_日期.json`。

### 6.4 `export_today_books.py` — 按日导出元数据

- 从缓存筛选 **`on_shelf_time == TARGET_DATE`**（默认今天）。  
- 输出 **`01_批量生产/output/tomato_new_books_{日期}_{时间戳}.csv/json`**。  
- CSV 字段包含：`book_id`、`book_name`、`author`、`word_count`、`chapter_amount`、`genre`、`creation_status`、`permission_status`、`on_shelf_time`、`latest_update_time`、`category_text`、`first_seen`、`distributors`。  
- 打印分销商分布、字数统计、热门标签 Top10 等。

### 6.5 `download_30_today.py` — 今日新书下载（最多 30 本）

- 从缓存取 **`on_shelf_time == 今天`** 的书，按 **`latest_update_time` 降序**，取前 **30** 本。  
- 每本拉取 **`chapters_per_book`（默认 2）** 章正文。  
- 请求间隔 **`qps_delay`（默认 0.5s）**；启动前 **清除代理环境变量**（避免走代理失败）。  
- 输出目录：**`批量制作/模板制作/素材库/小说/`**（与滚屏输入目录相同；文件名仍含「今日新书」以区分来源）  
- 文件名：`{序号}_{书名截断}_今日新书_{月日}.txt`。  
- 文件头：书名、作者、字数、标签、上架时间、BookID、下载时间、分隔线；正文按章拼接。

### 6.6 `download_top20_over13k.py` — 今日 13000 字以上 TOP20

- 从缓存筛选 **今日上架** 且 **`word_count ≥ 13000`**，按字数 **降序**，取 **20** 本。  
- 章节数与保存格式同 6.5。  
- 输出目录：**`批量制作/模板制作/素材库/小说/`**（同上；文件名含「13k 以上新书」）  
- 文件名含 **`13k 以上新书`** 与日期。

### 6.7 `make_analysis_table.py` — 分析表生成

- 输入：**export 产出的 CSV**（需含规定列）。  
- 筛选：`on_shelf_time == target_date` 且 `word_count ≥ min_word_count`（默认 13000）。  
- 排序：按字数降序；可选 **`--top-n`**。  
- 可选 **`--use-default-authors`**：启用内置作者白名单，先白名单再其他；可与 **`--fill-with-others`** 组合在不足 top-n 时补位。  
- 输出：默认同目录 `analysis_today_{日期}_over{阈值}.csv`。

---

## 7. 目录与文件约定

| 路径 | 说明 |
|------|------|
| `生产系统/cache/monitor/all_books_cache.json` | 短篇元数据主缓存 |
| `生产系统/cache/monitor/book_index.json` | 最近扫描元信息 |
| `生产系统/logs/monitor_report_*.json` | 单次监控报告 |
| `生产系统/logs/daily_scan_log_*.json` | 每日合并任务日志 |
| `01_批量生产/output/` | 导出 CSV/JSON |
| `模板制作/素材库/小说/` | 下载脚本输出的 txt（今日新书 / 13k 以上新书 等由文件名区分） |

---

## 8. 配置参数汇总（脚本内常量）

| 模块 | 参数 | 典型值 | 说明 |
|------|------|--------|------|
| short_story_monitor | pages_per_dist | 100 | 每分销商最大页数 |
| short_story_monitor | page_size | 100 | 每页条数 |
| short_story_monitor | qps_limit | 1 | 请求间隔控制 |
| download_* | max_books | 30 / 20 | 本日下载本数上限 |
| download_* | chapters_per_book | 2 | 每本实际落章数 |
| download_* | qps_delay | 0.5s | 章节请求间隔 |
| download_top20 | min_word_count | 13000 | 高字数筛选 |

---

## 9. 错误处理与可观测性

- **API 失败**：`get_book_list` / `get_chapter_list` / `get_chapter_content` 返回非 200 或异常时，下载脚本记录失败列表并继续下一本。  
- **空章节**：记为失败并汇总打印。  
- **daily_full_scan**：任一次子进程失败会在日志中保留 stderr 片段；合并仍依赖成功产生的备份文件。  
- **代理**：下载脚本显式 `disable_proxy_env()`，若环境必须走代理需在后续版本中改为可配置。

---

## 10. 非功能需求

| 类别 | 要求 |
|------|------|
| 性能 | 全量扫描耗时可到数十分钟量级；每日任务应可无人值守，超时需告警。 |
| 可靠性 | 三次扫描合并降低单轮漏扫；关键步骤写本地 JSON 日志便于复盘。 |
| 合规 | 仅使用开放平台授权范围内的数据；密钥与访问频次遵守合同约定。 |
| 编码 | 输出文本统一 UTF-8。 |

---

## 11. 风险与开放问题

1. **平台字段变更**：`genre`、`creation_status`、`permission_status` 与「短篇」定义若调整，筛选逻辑需即时更新。  
2. **今日判定**：`on_shelf_time` 与时区、字符串格式需与 API 一致；跨日跑批时注意 `TARGET_DATE`。  
3. **默认密钥**：仓库若含占位密钥，必须视为泄露风险，生产环境轮换。  
4. **章节 ID 字段**：下载脚本兼容 `id` 与 `chapter_id` 两种键名，若 API 再变需兼容。  
5. **分析表白名单**：`make_analysis_table.py` 内置作者集合为业务策略，是否长期维护需产品确认。

---

## 12. 附录：建议执行清单（运维）

1. 配置 `生产系统/.env`（API URL、密钥、分销商列表）。  
2. 定时任务：每日执行 **`daily_full_scan.py`**（或至少 **`short_story_monitor.py`**）。  
3. 按需执行 **`download_30_today.py`** 或 **`download_top20_over13k.py`**。  
4. 若需自定义日期导出：设置 **`TARGET_DATE=YYYY-MM-DD`** 后运行 **`export_today_books.py`**。  
5. 对 export 的 CSV 运行 **`make_analysis_table.py`** 生成运营向分析表。

---

*文档结束*
