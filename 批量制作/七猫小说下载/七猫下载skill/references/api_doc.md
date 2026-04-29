# 七猫小说 API 文档摘要

## 基础信息

**API 基础 URL**: `https://new-media-iaa-mapi.qimao.com/mapi/v1`

**认证方式**: 
- `admin_account_name`: 总账号用户名
- `access_key`: 开发者账号的 access_key
- `secret_key`: 用于签名（不直接发送）
- `random`: 随机数
- `timestamp`: 时间戳（秒）
- `sign`: MD5 签名

## 签名算法

```python
def get_sign(params, secret_key):
    # 1. Query 参数按字典序排序
    sorted_params = sorted(params.items())
    
    # 2. 拼接成 key=value&key=value 格式
    param_str = '&'.join([f"{k}={v}" for k, v in sorted_params])
    
    # 3. 末尾追加 secret_key
    sign_str = param_str + secret_key
    
    # 4. MD5 计算（小写）
    sign = hashlib.md5(sign_str.encode('utf-8')).hexdigest()
    
    return sign
```

## 核心 API

### 1. 获取书单列表
```
GET /booklist
参数：admin_account_name, page, page_size
返回：书籍 ID 列表
```

### 2. 获取书籍信息
```
GET /book-info
参数：admin_account_name, book_id
返回：书籍信息（书名、作者、字数、分类等）
```

### 3. 获取免费章节内容
```
GET /chapter/free-content
参数：admin_account_name, book_id
返回：章节列表（通常 3 章免费）
```

## 频控限制

- **QPS**: 2 次/秒
- **超限错误码**: 110001

## 返回码

| code | 说明 | 排查建议 |
|------|------|----------|
| 0 | 成功 | - |
| 110001 | 请求被限流 | 请求频率过高，请稍后再试 |
| 110002 | 时间戳过期 | 确认 timestamp 字段赋值逻辑 |
| 120001 | access_key 无效 | 检查 access_key 是否正确 |
| 120003 | 签名校验失败 | 参考签名算法 |
| 130001 | 总账号用户名不合法 | 检查 admin_account_name |
| 140001 | 请求参数错误 | 参考 API 文档核对参数 |
| 150001 | 服务内部异常 | 稍后重试或联系七猫 |

## 数据格式

### 书籍信息
```json
{
  "id": 1660882,
  "name": "书名",
  "author": "作者",
  "word_count": 40998,
  "category_1": "都市",
  "category_2": "都市生活"
}
```

### 章节内容
```json
{
  "num": 1,
  "text": "<p>段落 1</p><p>段落 2</p>..."
}
```

## 注意事项

1. **免费章节限制**: 通常只有前 3 章免费
2. **时间戳时效**: 必须在 10 分钟内
3. **签名计算**: secret_key 不参与 URL 传输，只用于签名
4. **QPS 限制**: 建议请求间隔 >= 0.6 秒

---

**完整文档**: 参考用户提供的《【七猫新媒体 IAA 分销】API 对接文档》
