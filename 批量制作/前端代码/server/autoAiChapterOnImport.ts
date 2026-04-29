import fs from 'fs';
import path from 'path';
import { runAiNovelChapterOnTextAsync } from './aiNovelChapterRun';
import { readAiChapterMarker, writeAiChapterMarker } from './aiChapterMarker';
import {
  assessAiChapterOutputQuality,
  prepareNovelTextForAiChapter,
} from './aiNovelChapterQuality';
import { buildAndWriteAiChaptersSidecar } from './novelChapterPreprocess';
import { invalidateNovelPathIndex } from './novelPathIndex';
import { walkFiles } from './lib/fsutil';
import { releaseAiChapterLock, tryAcquireAiChapterLock } from './aiChapterLock';

const inFlightFiles = new Set<string>();

/**
 * 是否在「首次写入小说库 txt」后自动跑大模型切章并生成 AI 章节 sidecar（异步，不阻塞入库接口）。
 * **默认开启**；在运行 npm run api 时设置 `AI_CHAPTER_ON_IMPORT=0`（或 false/off/no）可关闭。
 */
export function isAutoAiChapterOnImportEnabled(): boolean {
  const v = String(process.env.AI_CHAPTER_ON_IMPORT ?? '').toLowerCase().trim();
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') {
    return false;
  }
  // 未设置或 1 / true / yes / on 等：默认**开启**自动 AI 切章
  return true;
}

/**
 * 入库后调用：已存在 .ai_chapter.v1.json 则跳过，避免与手动/批量「AI 切章」重复跑。
 */
export function scheduleAutoAiChapterAfterImport(targetFile: string, context: string): void {
  if (!isAutoAiChapterOnImportEnabled()) return;
  if (!fs.existsSync(targetFile)) return;
  if (readAiChapterMarker(targetFile)) {
    // eslint-disable-next-line no-console
    console.log(`[auto-ai-chapter] 跳过(已有AI标记) ${context}: ${path.basename(targetFile)}`);
    return;
  }
  const key = path.resolve(targetFile);
  if (inFlightFiles.has(key)) {
    // eslint-disable-next-line no-console
    console.log(`[auto-ai-chapter] 跳过(同文件已在处理栈) ${path.basename(targetFile)}`);
    return;
  }
  inFlightFiles.add(key);
  // eslint-disable-next-line no-console
  console.log(`[auto-ai-chapter] 已排队 ${context}: ${path.basename(targetFile)}`);
  setImmediate(() => {
    void runAutoAiChapterInBackground(targetFile, context).finally(() => {
      inFlightFiles.delete(key);
    });
  });
}

function logLine(msg: string) {
  // eslint-disable-next-line no-console
  console.log(`[auto-ai-chapter] ${msg}`);
}

async function runAutoAiChapterInBackground(targetFile: string, context: string): Promise<void> {
  const lockOwner = `auto-ai-chapter:${context}:${path.basename(targetFile)}`;
  try {
    if (!isAutoAiChapterOnImportEnabled()) return;
    if (!fs.existsSync(targetFile)) {
      logLine(`文件已不存在: ${context} ${path.basename(targetFile)}`);
      return;
    }
    if (readAiChapterMarker(targetFile)) {
      logLine(`已跳过(排队期间已产生标记): ${path.basename(targetFile)}`);
      return;
    }
    if (!tryAcquireAiChapterLock(targetFile, lockOwner)) {
      logLine(`跳过 ${context} ${path.basename(targetFile)}: 该书正被其他 AI 切章任务占用`);
      return;
    }
    const raw = fs.readFileSync(targetFile, 'utf-8');
    if (!String(raw).trim()) return;
    const prepared = prepareNovelTextForAiChapter(raw);
    if (!prepared.text.trim()) {
      logLine(`跳过 ${context} ${path.basename(targetFile)}: 净化后无可切章正文`);
      return;
    }

    const r = await runAiNovelChapterOnTextAsync(prepared.text);
    if (r.ok === false) {
      logLine(`失败 ${context} ${path.basename(targetFile)}: ${r.error}`);
      return;
    }
    const quality = assessAiChapterOutputQuality(prepared.text, r.text, prepared.plainTextLength);
    if (!quality.ok) {
      logLine(
        `跳过生成 sidecar ${context} ${path.basename(targetFile)}: ${quality.issues.join('；')}`,
      );
      return;
    }

    buildAndWriteAiChaptersSidecar(targetFile, r.text.replace(/^\uFEFF/, ''));
    try {
      writeAiChapterMarker(targetFile);
    } catch (e) {
      logLine(`写标记文件失败: ${e}`);
    }
    try {
      invalidateNovelPathIndex();
    } catch {
      /* ignore */
    }
    logLine(`完成 ${context} ${path.basename(targetFile)} · AI 章节 sidecar 已生成`);
  } catch (e) {
    logLine(`异常 ${context} ${path.basename(targetFile)}: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    releaseAiChapterLock(targetFile, lockOwner);
  }
}

function isBackupPath(file: string) {
  return file.includes(`${path.sep}_qimao_full_batch_bak${path.sep}`);
}

/**
 * 番茄 download_selected_books 成功后，按「任务开始后写入」+ 数量选取新生成的 .txt
 */
export function findNewlyWrittenNovelsInOutputDir(
  outDir: string,
  sinceMs: number,
  maxCount: number,
): string[] {
  const abs = path.resolve(outDir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    return [];
  }
  const files = walkFiles(abs, new Set(['.txt'])).filter((f) => !isBackupPath(f));
  const withT = files
    .map((f) => ({ f, t: fs.statSync(f).mtimeMs }))
    .filter((x) => x.t >= sinceMs)
    .sort((a, b) => b.t - a.t);
  if (maxCount > 0 && withT.length > maxCount) {
    return withT.slice(0, maxCount).map((x) => x.f);
  }
  return withT.map((x) => x.f);
}

/**
 * 解析 `download_selected_books.py ... --book-id ...` 的 book-id 数量
 */
export function countBookIdArgsInScriptArgs(args: string[]): number {
  return args.filter((a) => a === '--book-id').length;
}

export function parseOutputDirFromScriptArgs(args: string[]): string | null {
  const i = args.indexOf('--output');
  if (i >= 0 && args[i + 1]) {
    return String(args[i + 1]);
  }
  return null;
}
