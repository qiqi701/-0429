import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { paths } from './config';

export type AiNovelJsonResult =
  | { ok: true; text: string }
  | {
      ok: false;
      error: string;
      errorCode?: string;
      validationErrors?: Array<{
        code: string;
        message: string;
        meta?: Record<string, unknown>;
      }>;
      stderr?: string;
      exitCode?: number;
    };

const MB50 = 50 * 1024 * 1024;
const FIFTEEN_MIN = 15 * 60 * 1000;

function tailMeaningful(text: string, maxLen = 500) {
  return String(text || '')
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' | ')
    .slice(0, maxLen);
}

function resolveAiNovelRunner(text: string):
  | {
      ok: true;
      py: string;
      script: string;
      payload: string;
    }
  | {
      ok: false;
      result: AiNovelJsonResult;
    } {
  const script = paths.aiNovelChapterScript;
  if (!fs.existsSync(script)) {
    return {
      ok: false,
      result: { ok: false, error: `未找到切章脚本：${script}（请确认 批量制作/ai_novel_chapter 已部署）` },
    };
  }
  const scriptDir = path.dirname(script);
  const dotenvFile = path.join(scriptDir, '.env');
  if (!fs.existsSync(dotenvFile)) {
    return {
      ok: false,
      result: {
        ok: false,
        error: `缺少 AI 切章配置：未找到 ${dotenvFile}。请先由 ${path.join(scriptDir, '.env.example')} 复制为 .env，并填写 OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODEL。`,
      },
    };
  }
  const py = (process.env.PYTHON || process.env.PYTHON3 || 'python3').trim() || 'python3';
  return {
    ok: true,
    py,
    script,
    payload: JSON.stringify({ text: String(text || '') }),
  };
}

function parseAiNovelJsonResult(rawStdout: string, stderrText: string, exitCode?: number): AiNovelJsonResult {
  const raw = String(rawStdout || '').trim();
  if (!raw) {
    const stderrHint = tailMeaningful(stderrText);
    return {
      ok: false,
      error: stderrHint || 'AI 切章子进程无输出',
      stderr: stderrText,
      exitCode,
    };
  }
  try {
    const o = JSON.parse(raw) as {
      ok?: boolean;
      text?: string;
      error?: string;
      errorCode?: string;
      validationErrors?: Array<{
        code?: string;
        message?: string;
        meta?: Record<string, unknown>;
      }>;
    };
    if (o && o.ok === true && typeof o.text === 'string') {
      return { ok: true, text: o.text };
    }
    if (o && o.ok === false && typeof o.error === 'string') {
      return {
        ok: false,
        error: o.error,
        errorCode: typeof o.errorCode === 'string' ? o.errorCode : undefined,
        validationErrors: Array.isArray(o.validationErrors)
          ? o.validationErrors
              .filter((item) => item && typeof item.code === 'string' && typeof item.message === 'string')
              .map((item) => ({
                code: String(item.code),
                message: String(item.message),
                meta: item.meta && typeof item.meta === 'object' ? item.meta : undefined,
              }))
          : undefined,
        stderr: stderrText,
        exitCode,
      };
    }
  } catch {
    /* 非 JSON 时回退为原始文本错误 */
  }
  return {
    ok: false,
    error: `切章子进程返回无法解析的响应：${raw.slice(0, 400)}`,
    stderr: stderrText,
    exitCode,
  };
}

/**
 * 调用 `ai_novel_chapter/novel_chapter.py --json-stdio`，对全文做通义/DeepSeek 等兼容 API 切章。
 * 需同目录或环境变量中已配置好 API Key，且本机有 `python3`（或 `PYTHON`）。
 */
export function runAiNovelChapterOnText(text: string): AiNovelJsonResult {
  const setup = resolveAiNovelRunner(text);
  if (setup.ok === false) {
    return setup.result;
  }
  const r = spawnSync(setup.py, [setup.script, '--json-stdio'], {
    input: setup.payload,
    encoding: 'utf-8',
    maxBuffer: MB50,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    timeout: FIFTEEN_MIN,
  });
  if (r.error) {
    return { ok: false, error: r.error.message, stderr: String(r.stderr || ''), exitCode: r.status ?? undefined };
  }
  if (r.signal) {
    return {
      ok: false,
      error: `进程被 ${r.signal} 终止（可能超时 ${FIFTEEN_MIN}ms）`,
      stderr: String(r.stderr || ''),
    };
  }
  const stderrText = String(r.stderr || '').trim();
  return parseAiNovelJsonResult(String(r.stdout || ''), stderrText, r.status ?? undefined);
}

export function runAiNovelChapterOnTextAsync(
  text: string,
  options?: {
    onStderr?: (text: string) => void;
    onStdout?: (text: string) => void;
    timeoutMs?: number;
  },
): Promise<AiNovelJsonResult> {
  const setup = resolveAiNovelRunner(text);
  if (setup.ok === false) {
    return Promise.resolve(setup.result);
  }

  const timeoutMs = Math.max(1000, options?.timeoutMs ?? FIFTEEN_MIN);
  return new Promise((resolve) => {
    const child = spawn(setup.py, [setup.script, '--json-stdio'], {
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finish = (result: AiNovelJsonResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 2000);
    }, timeoutMs);

    child.on('error', (error) => {
      finish({
        ok: false,
        error: error.message,
        stderr: String(stderr || ''),
      });
    });

    child.stdout.on('data', (chunk) => {
      const textChunk = chunk.toString();
      stdout += textChunk;
      options?.onStdout?.(textChunk);
    });

    child.stderr.on('data', (chunk) => {
      const textChunk = chunk.toString();
      stderr += textChunk;
      options?.onStderr?.(textChunk);
    });

    child.on('close', (code, signal) => {
      if (timedOut) {
        finish({
          ok: false,
          error: `AI 切章执行超时（>${timeoutMs}ms）`,
          stderr: String(stderr || '').trim(),
          exitCode: typeof code === 'number' ? code : undefined,
        });
        return;
      }
      if (signal) {
        finish({
          ok: false,
          error: `进程被 ${signal} 终止`,
          stderr: String(stderr || '').trim(),
          exitCode: typeof code === 'number' ? code : undefined,
        });
        return;
      }
      finish(parseAiNovelJsonResult(stdout, String(stderr || '').trim(), typeof code === 'number' ? code : undefined));
    });

    child.stdin.end(setup.payload);
  });
}

export function describeAiNovelScript(): string {
  return path.normalize(paths.aiNovelChapterScript);
}
