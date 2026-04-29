# 账号管理功能规划

## 目标

给系统增加一套可控的账号体系，支持一个主账户统一管理，并由主账户批量创建、停用、重置和回收多个子账号。子账号只看到被授权的功能和数据，避免所有人共用同一个系统入口。

## 当前现状

当前账号页只是在维护一份 `UserAccount[]` 列表：

- 前端页面：`src/components/settings/AccountManagement.tsx`
- 接口：`GET/POST/PUT/DELETE /api/accounts`
- 存储：`.local-state/user-accounts.json`

它还不是真正的登录与权限系统，缺少下面这些核心能力：

- 没有登录态和密码体系
- 没有主账号/子账号关系
- 没有权限控制
- 没有账号开通、停用、重置流程
- 没有操作审计

## 推荐账号模型

### 1. 主账户

主账户建议作为系统唯一超级管理员，拥有全部权限：

- 创建子账号
- 设置子账号角色
- 指定子账号可访问模块
- 重置密码
- 停用/启用账号
- 查看登录记录和操作日志
- 配置资源额度和任务上限

建议字段：

- `id`
- `username`
- `nickname`
- `accountType: 'Primary'`
- `passwordHash`
- `salt`
- `status: 'Active' | 'Disabled'`
- `lastLoginAt`
- `createdAt`

### 2. 子账号

子账号由主账户创建，不允许自行升级权限。

建议字段：

- `id`
- `parentAccountId`
- `username`
- `nickname`
- `accountType: 'SubAccount'`
- `roleCode`
- `status`
- `passwordHash`
- `lastLoginAt`
- `createdAt`
- `expiresAt?`
- `remark?`

### 3. 角色与权限

不要继续使用现在这种纯文本 `roleGroup`，建议拆成角色编码和权限点。

建议角色：

- `super_admin`：主账户，拥有全部权限
- `operations_manager`：运营负责人，可管理小说、素材、任务
- `editor`：剪辑/制作，只能制作视频和查看任务
- `reviewer`：审核，只能查看和审核结果
- `viewer`：只读查看

建议权限点：

- `novel.read`
- `novel.import`
- `novel.ai_chapter`
- `material.read`
- `material.write`
- `video.create`
- `video.manage`
- `account.read`
- `account.write`
- `system.config`
- `audit.read`

## 建议数据结构

现有 `UserAccount` 建议升级为两层：

### 1. 账号主表 `accounts`

- `id`
- `parentAccountId`
- `accountType`
- `username`
- `nickname`
- `passwordHash`
- `mobile`
- `email`
- `status`
- `roleCode`
- `lastLoginAt`
- `createdAt`
- `updatedAt`

### 2. 角色表 `roles`

- `code`
- `name`
- `permissions`
- `isSystem`

### 3. 登录会话表 `sessions`

- `id`
- `accountId`
- `tokenHash`
- `createdAt`
- `expiresAt`
- `lastSeenAt`
- `clientIp`
- `userAgent`

### 4. 操作审计表 `audit_logs`

- `id`
- `operatorAccountId`
- `action`
- `targetType`
- `targetId`
- `detail`
- `createdAt`

## 功能流程建议

### 1. 主账户开通子账号

1. 主账户进入账号管理页
2. 点击“创建子账号”
3. 填写用户名、昵称、角色、有效期、备注
4. 系统生成初始密码或邀请链接
5. 子账号首次登录后强制修改密码

### 2. 主账户批量生成子账号

适合团队扩编场景：

1. 输入数量或导入名单
2. 统一选择角色模板
3. 系统批量生成账号和初始密码
4. 导出账号清单

### 3. 子账号权限控制

前端：

- 侧边栏按权限显示
- 按钮按权限禁用或隐藏
- 页面级路由拦截

后端：

- 所有 `/api/*` 接口按权限校验
- 高风险操作追加审计日志

## 页面规划

### 1. 登录页

- 用户名
- 密码
- 首次登录改密
- 记住登录状态

### 2. 账号管理页

建议拆成三个页签：

- `账号列表`
- `角色权限`
- `登录审计`

### 3. 子账号详情页

- 基础信息
- 当前权限
- 最近登录记录
- 最近操作记录
- 重置密码
- 停用/启用

## 接口规划

在现有 `/api/accounts` 基础上建议扩展为：

- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/me`
- `POST /api/accounts`
- `GET /api/accounts`
- `GET /api/accounts/:id`
- `PUT /api/accounts/:id`
- `POST /api/accounts/:id/reset-password`
- `POST /api/accounts/:id/toggle-status`
- `POST /api/accounts/batch-create`
- `GET /api/roles`
- `PUT /api/roles/:code`
- `GET /api/audit-logs`

## 分阶段实施建议

### 第一阶段：最小可用

目标是让系统真正有主账号和子账号。

- 增加登录接口和本地会话
- 增加主账户/子账号字段
- 新增密码哈希存储
- 账号页支持创建、停用、重置密码
- 前端接入基础登录态

### 第二阶段：权限落地

- 增加角色表和权限点
- 前端菜单按权限显示
- 后端接口统一鉴权中间件
- 关键操作写审计日志

### 第三阶段：团队化管理

- 批量创建子账号
- 子账号有效期
- 账号额度控制
- 登录日志和操作追踪

## 与当前系统的兼容策略

为了不一次性推翻现有页面，建议先兼容当前 `UserAccount`：

1. 在 `shared/types.ts` 扩展字段，不先删旧字段
2. `roleGroup` 逐步迁移为 `roleCode`
3. `teamLeader` 逐步迁移为 `parentAccountId` 或 `ownerAccountId`
4. 现有 `.local-state/user-accounts.json` 先做本地迁移
5. 等登录和鉴权稳定后，再清理旧字段

## 建议下一步

最值得先做的是下面这一组：

1. 增加主账户登录
2. 账号表增加 `accountType / parentAccountId / roleCode / status / passwordHash`
3. 新增“创建子账号”“重置密码”“停用账号”
4. 给素材、小说、制作视频接口加最基础的登录校验

这样改完后，这个系统就从“本地账号名单”变成“可管理的主账号/子账号系统”了。
