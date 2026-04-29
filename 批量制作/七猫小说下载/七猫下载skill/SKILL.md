# 七猫小说下载 Skill

**版本**: 1.0.1  
**作者**: WALL-E  
**创建日期**: 2026-04-22  
**描述**: 从七猫小说 IAA 分销平台批量下载小说的免费章节内容

**凭证**：勿写入 `skill.json`（仓库内为占位空字符串）。在 **`七猫小说下载` 根目录** 配置 `.env`（模板见 `../.env.example`），或导出环境变量 `QIMAO_ADMIN_ACCOUNT_NAME`、`QIMAO_ACCESS_KEY`、`QIMAO_SECRET_KEY`；可选 `QIMAO_BASE_URL`、`QIMAO_DEFAULT_OUTPUT`。详见 `scripts/download.py`。

---

## 能力列表

### 1. 批量下载小说
- **功能**: 从七猫 API 批量下载小说的免费章节
- **参数**:
  - `books_count`: 下载书籍数量（默认 5 本）
  - `chapters_per_book`: 每本下载章节数（默认 3 章，受 API 限制）
  - `output_dir`: 输出目录（空则使用 `QIMAO_DEFAULT_OUTPUT` 或 `七猫小说下载/output`）
- **返回**: 下载结果统计

### 2. 获取书单列表
- **功能**: 获取七猫平台最新书单
- **参数**: `page`, `page_size`
- **返回**: 书籍 ID 列表

### 3. 获取书籍信息
- **功能**: 获取单本书的详细信息
- **参数**: `book_id`
- **返回**: 书籍信息（书名、作者、字数、分类等）

### 4. 获取章节内容
- **功能**: 获取书籍的免费章节内容
- **参数**: `book_id`
- **返回**: 章节列表（通常 3 章免费）

---

## 使用示例

在仓库中路径为：`批量制作/七猫小说下载/七猫下载skill/`（先配置 `.env`）。

```bash
cd "/path/to/批量制作/七猫小说下载/七猫下载skill"
python3 scripts/download.py --books 5
```

```bash
python3 scripts/download.py --books 20 --output /path/to/output
```

### API 配置（示意，**禁止**在文档或 skill.json 中填真实密钥）

```json
{
  "base_url": "https://new-media-iaa-mapi.qimao.com/mapi/v1",
  "admin_account_name": "<从 QIMAO_ADMIN_ACCOUNT_NAME 读取>",
  "access_key": "<从 QIMAO_ACCESS_KEY 读取>",
  "secret_key": "<从 QIMAO_SECRET_KEY 读取>"
}
```

实际值仅通过环境变量或 `七猫小说下载/.env` 注入。

### 下载配置（skill.json 中非敏感项）

```json
{
  "qps_delay": 0.6,
  "timeout": 30
}
```

---

## 文件结构

```
七猫小说下载/
├── .env.example          # 环境变量模板（在上一级「七猫小说下载」目录）
├── 七猫下载skill/
│   ├── SKILL.md
│   ├── skill.json        # 不含密钥
│   ├── scripts/
│   │   └── download.py
│   └── references/
│       └── api_doc.md
```

---

## 注意事项

1. **免费章节限制**: 七猫 API 只提供免费章节（通常 3 章）
2. **频控限制**: API 限制 2 次/秒，脚本已做间隔
3. **账号配置**: 仅通过 `QIMAO_*` / `.env` 提供，**勿提交**含密钥的 `skill.json` 或 `.env`
4. **输出目录**: 确保目标路径有写权限

---

## 更新日志

### v1.0.1
- 凭证改由环境变量 `QIMAO_*` 与 `七猫小说下载/.env` 提供；`skill.json` 仅保留占位
- 默认输出目录：未设时为 `七猫小说下载/output`

### v1.0.0 (2026-04-22)
- 初始版本
