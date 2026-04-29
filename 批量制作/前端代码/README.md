<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Local Novel Video Console

本目录运行的是一个本地前端控制台，前端通过 Vite 启动，后端是同目录下的 Express 服务，后端再去编排工作区里的 Python 脚本与素材库。

## Run Locally

**Prerequisites:** Node.js、Python 3、`ffmpeg`、`ffprobe`

1. Install dependencies:
   `npm install`
2. Start the local API:
   `npm run api`
3. In another terminal, run the frontend:
   `npm run dev`

默认会把 `/api/*` 代理到 `http://127.0.0.1:8787`。如果你的 API 运行在其他地址，可以在 `.env.local` 中设置 `API_PROXY_TARGET`。

认证说明：

- 不再内置固定默认密码。
- 如果未设置 `NOVEL_VIDEO_PRIMARY_PASSWORD`，API 首次启动时会在终端日志打印主账户的一次性临时密码。
- 已存在但仍使用历史默认密码的账号，会在服务启动后自动轮换，并把新临时密码打印到 API 日志。

## LAN Deploy

适合 5 人左右的最小内网部署：

1. 在本机先构建前端：
   `npm run build`
2. 用单进程同时提供页面和 API：
   `npm run api:lan`
3. 让同局域网机器访问：
   `http://你的局域网IP:8787`

说明：

- `server/app.ts` 会在 `dist/` 存在时直接托管前端页面，因此内网用户只需要访问一个端口。
- 建议在局域网部署前先设置 `NOVEL_VIDEO_PRIMARY_PASSWORD`，避免依赖临时密码日志。
- `POST /api/novels/ai-chapter-split` 已改为后台异步排队，同一本书会自动互斥，避免多人同时重复切章覆盖正文。
- 如需常驻运行，可在本目录执行：
  `npx pm2 start ecosystem.config.cjs`
