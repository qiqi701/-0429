import 'dotenv/config';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createApp } from './app';
import { PORT, paths } from './config';

const app = createApp();
const HOST = String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';
const serverLockFile = path.join(paths.localStateDir, 'api-server.lock.json');

function ensureLocalStateDir() {
  fs.mkdirSync(paths.localStateDir, { recursive: true });
}

function canReuseLock(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: string }).code || '') : '';
    return code === 'ESRCH';
  }
}

function acquireServerLock() {
  ensureLocalStateDir();
  if (fs.existsSync(serverLockFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(serverLockFile, 'utf-8')) as { pid?: unknown; host?: unknown; port?: unknown };
      const existingPid = Number(raw?.pid);
      if (!canReuseLock(existingPid)) {
        const existingHost = String(raw?.host || 'unknown');
        const existingPort = Number(raw?.port || PORT);
        console.error(
          `[api] 检测到已有服务实例正在运行（pid=${existingPid}，${existingHost}:${existingPort}）。请先停止旧实例，避免同端口双进程导致页面命中旧版本。`,
        );
        process.exit(1);
      }
    } catch {
      /* 损坏锁文件直接覆盖 */
    }
  }
  fs.writeFileSync(
    serverLockFile,
    JSON.stringify({ pid: process.pid, host: HOST, port: PORT, startedAt: new Date().toISOString() }, null, 2),
    'utf-8',
  );
}

function releaseServerLock() {
  try {
    if (!fs.existsSync(serverLockFile)) return;
    const raw = JSON.parse(fs.readFileSync(serverLockFile, 'utf-8')) as { pid?: unknown };
    if (Number(raw?.pid) === process.pid) {
      fs.unlinkSync(serverLockFile);
    }
  } catch {
    /* ignore */
  }
}

function collectLanUrls(host: string, port: number) {
  if (host !== '0.0.0.0' && host !== '::') return [];
  const urls = new Set<string>();
  const interfaces = os.networkInterfaces();
  for (const infos of Object.values(interfaces)) {
    for (const info of infos || []) {
      if (!info || info.internal || info.family !== 'IPv4') continue;
      urls.add(`http://${info.address}:${port}`);
    }
  }
  return [...urls].sort();
}

acquireServerLock();

process.on('exit', releaseServerLock);
process.on('SIGINT', () => {
  releaseServerLock();
  process.exit(0);
});
process.on('SIGTERM', () => {
  releaseServerLock();
  process.exit(0);
});

app.listen(PORT, HOST, () => {
  console.log(`Local API server listening on http://${HOST}:${PORT}`);
  const lanUrls = collectLanUrls(HOST, PORT);
  if (lanUrls.length > 0) {
    console.log('[api] 局域网访问地址：');
    for (const url of lanUrls) {
      console.log(`  - ${url}`);
    }
  }
  console.log('[api] 已注册 POST /api/novels/ai-chapter-split（AI 切章）；若前端报 Cannot POST，请完全重启本进程）');
});
