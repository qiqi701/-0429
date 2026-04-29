import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

export interface CommandHealthCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export function runtimeEnv(): NodeJS.ProcessEnv {
  const homebrewBin = '/opt/homebrew/bin';
  const currentPath = process.env.PATH || '';
  return {
    ...process.env,
    PATH: currentPath.startsWith(homebrewBin) ? currentPath : `${homebrewBin}:${currentPath}`,
  };
}

export function checkCommand(command: string, args: string[] = ['--version']): CommandHealthCheck {
  const result = spawnSync(command, args, { encoding: 'utf-8', timeout: 5000, env: runtimeEnv() });
  return {
    name: command,
    ok: result.status === 0,
    detail: (result.stdout || result.stderr || '').split('\n')[0] || '未找到',
  };
}

type CachedCommandHealth = {
  commands: CommandHealthCheck[];
  checkedAt: number;
  expiresAt: number;
};

const HEALTH_CACHE_TTL_MS = 45_000;
let cachedCommandHealth: CachedCommandHealth | null = null;

export function getCachedCommandHealth(options?: { force?: boolean; ttlMs?: number }) {
  const force = options?.force === true;
  const ttlMs = options?.ttlMs ?? HEALTH_CACHE_TTL_MS;
  const now = Date.now();
  if (!force && cachedCommandHealth && cachedCommandHealth.expiresAt > now) {
    return cachedCommandHealth;
  }

  const commands = [
    checkCommand('python3', ['--version']),
    checkCommand('ffmpeg', ['-version']),
    checkCommand('ffprobe', ['-version']),
  ];
  cachedCommandHealth = {
    commands,
    checkedAt: now,
    expiresAt: now + ttlMs,
  };
  return cachedCommandHealth;
}

function readDotenvMap(filepath: string) {
  const map = new Map<string, string>();
  if (!fs.existsSync(filepath)) return map;
  const text = fs.readFileSync(filepath, 'utf-8');
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    map.set(key, value);
  }
  return map;
}

export function getEnvConfigState(filepath: string, requiredKeys: string[]) {
  const fileExists = fs.existsSync(filepath);
  const dotenvMap = readDotenvMap(filepath);
  const keys = requiredKeys.map((key) => {
    const processValue = String(process.env[key] || '').trim();
    const fileValue = String(dotenvMap.get(key) || '').trim();
    const ok = processValue.length > 0 || fileValue.length > 0;
    return {
      key,
      ok,
      source: processValue.length > 0 ? 'process.env' : fileValue.length > 0 ? '.env' : 'missing',
    };
  });

  return {
    file: filepath,
    fileExists,
    ok: fileExists && keys.every((item) => item.ok),
    keys,
  };
}

export function resolveNovelSourceFileForPython(file: string): string {
  const s = String(file ?? '').trim();
  if (!s) {
    throw new Error('缺少本地正文 .txt 路径，无法调用预处理脚本');
  }
  return path.resolve(s);
}

export function mergeNovelVideoPythonEnv(base: NodeJS.ProcessEnv, sourceFile: string): NodeJS.ProcessEnv {
  const resolved = resolveNovelSourceFileForPython(sourceFile);
  return {
    ...base,
    NOVEL_VIDEO_SOURCE_FILE: resolved,
    NOVEL_VIDEO_SOURCE_BASENAME: path.basename(resolved),
  };
}
