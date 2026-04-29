import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { templateDir, outputDir } from './config';
import { resolveNovelSourceFileForPython, mergeNovelVideoPythonEnv, runtimeEnv } from './env';
import { resolveLibraryMaterialPath } from './materials';
import { listIndexedMaterials } from './materialIndex';
import { inferNovelStyleFromFile } from './styleCategory';
import { extractNovelCategory } from './parsing';
import { nowText, localDateTimeText, videoTaskRecencyMs } from './lib/time';
import { walkFiles, base64UrlEncode, safeRelative } from './lib/fsutil';
import { bumpTaskStream } from './sseTaskHub';
import { deleteIndexedOutputVideos, listIndexedOutputVideos, invalidateOutputVideoIndex } from './outputVideoIndex';
import type { AiChapterTaskOptions, AiRewriteTaskOptions, RuntimeTask, ScriptTaskOptions, VideoBookTaskOptions, VideoLayoutPayload } from './types';
import type { Material } from '../shared/types';
import { appendRuntimeTaskEvent, loadRuntimeTaskSnapshot, persistRuntimeTaskSnapshot } from './taskPersistence';
import {
  isAutoAiChapterOnImportEnabled,
  findNewlyWrittenNovelsInOutputDir,
  countBookIdArgsInScriptArgs,
  parseOutputDirFromScriptArgs,
  scheduleAutoAiChapterAfterImport,
} from './autoAiChapterOnImport';
import {
  assessAiChapterOutputQuality,
  prepareNovelTextForAiChapter,
} from './aiNovelChapterQuality';
import { buildAndWriteAiChaptersSidecar } from './novelChapterPreprocess';
import { invalidateNovelPathIndex } from './novelPathIndex';
import { writeAiChapterMarker } from './aiChapterMarker';
import { runAiNovelChapterOnTextAsync, type AiNovelJsonResult } from './aiNovelChapterRun';
import { releaseAiChapterLock, waitForAiChapterLock } from './aiChapterLock';
import { runAiNovelRewrite, splitNovelHeaderAndBody } from './aiRewriteRunner';
import { readAiRewriteMeta, writeAiRewriteForNovelTxt } from './aiRewriteStorage';

type RuntimeTaskState = 'Pending' | 'Rendering' | 'Completed' | 'Failed';

const runtimeTasks: RuntimeTask[] = loadRuntimeTaskSnapshot().map((task) => {
  const normalizedLogs = Array.isArray(task.logs) ? task.logs : [];
  if (task.status === 'Pending' || task.status === 'Rendering') {
    return {
      ...task,
      status: 'Failed',
      progress: 100,
      logs: [...normalizedLogs, `[${nowText()}] 服务重启，未恢复到本地内存队列的任务已标记为失败`],
      failureCode: task.failureCode || '服务重启，任务未恢复',
      completedAt: task.completedAt || nowText(),
    };
  }
  return { ...task, logs: normalizedLogs };
});
const videoTaskQueue: Array<{ task: RuntimeTask; options: ScriptTaskOptions }> = [];
const videoBookTaskQueue: Array<{ task: RuntimeTask; options: VideoBookTaskOptions }> = [];
const aiChapterTaskQueue: Array<{ task: RuntimeTask; options: AiChapterTaskOptions }> = [];
const aiRewriteTaskQueue: Array<{ task: RuntimeTask; options: AiRewriteTaskOptions }> = [];
let isAiChapterTaskQueueRunning = false;
let isAiRewriteTaskQueueRunning = false;
const MAX_CONCURRENT_RENDER_TASKS = Math.max(
  1,
  Math.min(2, Math.floor(Number(process.env.MAX_CONCURRENT_RENDER_TASKS || 1)) || 1),
);
const MAX_PENDING_RENDER_TASKS = Math.max(
  5,
  Math.min(200, Math.floor(Number(process.env.MAX_PENDING_RENDER_TASKS || 60)) || 60),
);
const MAX_CONCURRENT_VIDEO_BOOK_TASKS = Math.max(
  1,
  Math.min(2, Math.floor(Number(process.env.MAX_CONCURRENT_VIDEO_BOOK_TASKS || 1)) || 1),
);
const MAX_PENDING_VIDEO_BOOK_TASKS = Math.max(
  2,
  Math.min(50, Math.floor(Number(process.env.MAX_PENDING_VIDEO_BOOK_TASKS || 20)) || 20),
);
let activeRenderTaskCount = 0;
let activeVideoBookTaskCount = 0;
const aiChapterQueuedByFile = new Map<string, RuntimeTask>();
const aiRewriteQueuedByKey = new Map<string, RuntimeTask>();
const MAX_FINISHED_RUNTIME_TASKS = 200;

persistRuntimeTaskSnapshot(runtimeTasks);

function syncRuntimeTasks(reason?: { task?: RuntimeTask; type?: 'created' | 'updated' | 'completed' | 'failed' | 'log'; message?: string }) {
  pruneFinishedRuntimeTasks();
  persistRuntimeTaskSnapshot(runtimeTasks);
  if (reason?.task && reason.type && reason.type !== 'log') {
    appendRuntimeTaskEvent(reason.task, reason.type, reason.message);
  }
  bumpTaskStream();
}

export function appendTaskLog(task: RuntimeTask, text: string) {
  task.logs.push(text);
  if (task.logs.length > 200) {
    task.logs.splice(0, task.logs.length - 200);
  }
  persistRuntimeTaskSnapshot(runtimeTasks);
}

function pruneFinishedRuntimeTasks() {
  const active = runtimeTasks.filter((task) => task.status === 'Pending' || task.status === 'Rendering');
  const finished = runtimeTasks
    .filter((task) => task.status === 'Completed' || task.status === 'Failed')
    .sort((a, b) => videoTaskRecencyMs(b) - videoTaskRecencyMs(a));

  runtimeTasks.length = 0;
  runtimeTasks.push(...active, ...finished.slice(0, MAX_FINISHED_RUNTIME_TASKS));
}

function getRenderQueueState() {
  return {
    active: activeRenderTaskCount,
    activeLimit: MAX_CONCURRENT_RENDER_TASKS,
    pending: videoTaskQueue.length,
    pendingLimit: MAX_PENDING_RENDER_TASKS,
  };
}

function getVideoBookQueueState() {
  return {
    active: activeVideoBookTaskCount,
    activeLimit: MAX_CONCURRENT_VIDEO_BOOK_TASKS,
    pending: videoBookTaskQueue.length,
    pendingLimit: MAX_PENDING_VIDEO_BOOK_TASKS,
  };
}

const SCRIPT_EXIT_LOG_HINTS = [
  '❌',
  '缺少',
  '未找到',
  'FileNotFoundError',
  'Error:',
  '失败',
  'Traceback',
  'ffmpeg',
  'FFmpeg',
  'OSError',
];

function scriptExitFailureMessage(task: RuntimeTask, code: number | null) {
  const c = code ?? -1;
  const flat = task.logs.join('').replace(/\r\n/g, '\n');
  const lines = flat
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (SCRIPT_EXIT_LOG_HINTS.some((h) => line.includes(h)) && line.length < 2000) {
      return `Exited with code ${c} — ${line.slice(0, 500)}`;
    }
  }
  const tail = flat.trimEnd().slice(-500);
  if (tail) {
    return `Exited with code ${c} — ${tail.replace(/\n+/g, ' ').trim()}`;
  }
  return `Exited with code ${c}`;
}

function applyObservedProgressFromLog(task: RuntimeTask, text: string) {
  const matches = Array.from(
    text.matchAll(/\[进度\]\s*已扫\s*(\d+)\s*\/\s*(\d+)\s*(本|页)[，,]\s*命中\s*(\d+)\s*本[，,]\s*已写入\s*(\d+)\s*本/g),
  );
  if (matches.length === 0) return;
  const last = matches[matches.length - 1];
  const scanned = Number(last[1] || 0);
  const total = Number(last[2] || 0);
  if (!Number.isFinite(scanned) || !Number.isFinite(total) || total <= 0) return;
  const ratio = Math.max(0, Math.min(scanned / total, 1));
  const observedProgress = Math.max(5, Math.min(95, Math.round(ratio * 95)));
  task.progress = Math.max(task.progress || 0, observedProgress);
}

function runProcessCapture(options: {
  cwd: string;
  args: string[];
  command?: string;
  env?: NodeJS.ProcessEnv;
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(options.command || 'python3', options.args, {
      cwd: options.cwd,
      env: options.env,
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      options.onStdout?.(text);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      options.onStderr?.(text);
    });

    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code: typeof code === 'number' ? code : -1,
        stdout,
        stderr,
      });
    });
  });
}

function shuffleArray<T>(items: T[]): T[] {
  const next = items.slice();
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

function inferNovelStyleCategoryForTask(options: VideoBookTaskOptions): string | null {
  if (String(options.platform || '').trim() === '其他') {
    return null;
  }
  try {
    const sourceFile =
      options.contentSource === 'rewrite'
        ? (options.matchedNovel.renderFile || options.matchedNovel.file)
        : options.matchedNovel.file;
    const raw = fs.readFileSync(sourceFile, 'utf-8');
    const categoryText = extractNovelCategory(raw, '');
    return inferNovelStyleFromFile(sourceFile, categoryText, options.matchedNovel.title);
  } catch {
    return null;
  }
}

function selectSharedMaterial(
  materials: Material[],
  preferredCategory?: string | null,
): Material | null {
  const exactPool =
    preferredCategory && preferredCategory.trim()
      ? materials.filter((material) => String(material.category || '').trim() === preferredCategory.trim())
      : [];
  const pool = exactPool.length > 0 ? exactPool : materials;
  if (pool.length === 0) return null;
  return shuffleArray(pool)[0] ?? null;
}

function selectDistinctBgms(
  materials: Material[],
  desiredCount: number,
  preferredCategory?: string | null,
): Material[] {
  const exactPool =
    preferredCategory && preferredCategory.trim()
      ? materials.filter((material) => String(material.category || '').trim() === preferredCategory.trim())
      : [];
  const pool = exactPool.length > 0 ? exactPool : materials;
  if (pool.length === 0 || desiredCount <= 0) return [];
  const shuffled = shuffleArray(pool);
  if (shuffled.length >= desiredCount) {
    return shuffled.slice(0, desiredCount);
  }
  const result = shuffled.slice();
  let cursor = 0;
  while (result.length < desiredCount) {
    result.push(shuffled[cursor % shuffled.length]!);
    cursor += 1;
  }
  return result;
}

function buildNovelRenderMaterialPlan(
  options: VideoBookTaskOptions,
  chapterCount: number,
) {
  const styleCategory = inferNovelStyleCategoryForTask(options);
  const allMaterials = listIndexedMaterials();
  const backgroundMaterials = allMaterials.filter((material) => material.type === 'Background');
  const topLayerMaterials = allMaterials.filter((material) => material.type === 'TopLayer');
  const endFrameMaterials = allMaterials.filter((material) => material.type === 'EndFrame');
  const bgmMaterials = allMaterials.filter((material) => material.type === 'BGM');

  const sharedBackground =
    options.backgroundId === undefined
      ? selectSharedMaterial(backgroundMaterials, styleCategory)
      : null;
  const sharedTopLayer =
    options.topLayerId === undefined
      ? selectSharedMaterial(topLayerMaterials, null)
      : null;
  const sharedEndFrame =
    options.endFrameId === undefined
      ? selectSharedMaterial(endFrameMaterials, null)
      : null;
  const chapterBgms =
    options.bgmId === undefined
      ? selectDistinctBgms(bgmMaterials, chapterCount, styleCategory)
      : [];

  return {
    styleCategory,
    backgroundId: options.backgroundId === undefined ? (sharedBackground?.id ?? undefined) : options.backgroundId,
    topLayerId: options.topLayerId === undefined ? (sharedTopLayer?.id ?? undefined) : options.topLayerId,
    endFrameId: options.endFrameId === undefined ? (sharedEndFrame?.id ?? undefined) : options.endFrameId,
    bgmIds: options.bgmId === undefined ? chapterBgms.map((material) => material.id) : [],
    backgroundName: sharedBackground ? `${sharedBackground.category || '其他'} / ${sharedBackground.name}` : null,
    topLayerName: sharedTopLayer ? sharedTopLayer.name : null,
    endFrameName: sharedEndFrame ? sharedEndFrame.name : null,
    bgmNames: chapterBgms.map((material) => `${material.category || '其他'} / ${material.name}`),
  };
}

function appendVideoLayoutArgs(args: string[], layout?: VideoLayoutPayload) {
  if (!layout) return;
  args.push(
    '--text-top',
    String(layout.textTop),
    '--text-bottom',
    String(layout.textBottom),
    '--rolling-width',
    String(layout.rollingWidth),
    '--speed',
    String(layout.speed),
    '--font-size',
    String(layout.fontSize),
    '--line-spacing',
    String(layout.lineSpacing),
  );
  if (layout.delaySec != null && Number.isFinite(layout.delaySec)) {
    args.push('--delay-sec', String(layout.delaySec));
  }
  if (layout.firstLineY != null && Number.isFinite(layout.firstLineY)) {
    args.push('--first-line-y', String(layout.firstLineY));
  }
}

export function buildVideoTaskArgs(
  seq: string,
  selections: {
    backgroundId?: string | null;
    topLayerId?: string | null;
    endFrameId?: string | null;
    bgmId?: string | null;
    layout?: VideoLayoutPayload;
    onlyChapter?: number;
    renderOnly?: boolean;
    sourceFile?: string;
  },
) {
  const args = ['batch_sop_v2.py', '--seq', seq];
  if (selections.sourceFile) {
    args.push('--source-file', resolveNovelSourceFileForPython(selections.sourceFile));
  }
  if (selections.renderOnly) {
    args.push('--render-only');
  }

  if (typeof selections.backgroundId === 'string') {
    args.push('--background-image', resolveLibraryMaterialPath(selections.backgroundId, 'Background'));
  }

  if (selections.topLayerId === null) {
    args.push('--no-overlay');
  } else if (typeof selections.topLayerId === 'string') {
    args.push('--overlay-image', resolveLibraryMaterialPath(selections.topLayerId, 'TopLayer'));
  }

  if (selections.endFrameId === null) {
    args.push('--no-ending');
  } else if (typeof selections.endFrameId === 'string') {
    args.push('--ending-video', resolveLibraryMaterialPath(selections.endFrameId, 'EndFrame'));
  }

  if (typeof selections.bgmId === 'string' && selections.bgmId.length > 0) {
    args.push('--bgm-file', resolveLibraryMaterialPath(selections.bgmId, 'BGM'));
  }

  appendVideoLayoutArgs(args, selections.layout);

  if (typeof selections.onlyChapter === 'number' && Number.isFinite(selections.onlyChapter)) {
    const n = Math.floor(selections.onlyChapter);
    if (n >= 1) {
      args.push('--only-chapter', String(n));
    }
  }

  return args;
}

export type BatchSopPreprocessResult = {
  ok: boolean;
  any_success?: boolean;
  results: Array<{
    chapter_no: number;
    success: boolean;
    processed?: string;
    msg?: string;
  }>;
};

function parsePreprocessJsonFromOutput(stdout: string, stderr: string): BatchSopPreprocessResult | null {
  const lines = (stdout + '\n' + stderr)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? '';
    if (!line.startsWith('{')) {
      continue;
    }
    try {
      const data = JSON.parse(line) as Record<string, unknown>;
      if (
        Array.isArray(data.results) &&
        data.results.length > 0 &&
        data.results.every(
          (r) =>
            r &&
            typeof r === 'object' &&
            'chapter_no' in (r as object) &&
            'success' in (r as object),
        )
      ) {
        return data as BatchSopPreprocessResult;
      }
    } catch {
      // try next line
    }
  }
  return null;
}

function formatPreprocessFailureMessage(parsed: BatchSopPreprocessResult | null, combined: string, code: number): string {
  if (parsed?.results?.length) {
    const details = parsed.results
      .filter((r) => !r.success)
      .map((r) => `第${r.chapter_no}章: ${(r.msg || '未通过').trim()}`);
    if (details.length) {
      return `正文预处理未通过：${details.join('；')}`;
    }
  }
  return (
    combined.slice(0, 1200) || `正文预处理失败，退出码 ${code}（需先通过时长与章节校验）`
  );
}

export async function runBatchSopPreprocessOnlyAsync(
  seq: string,
  sourceFile: string,
  layout?: VideoLayoutPayload,
  task?: RuntimeTask,
): Promise<BatchSopPreprocessResult> {
  const normalizedSeq = String(seq || '').trim().padStart(3, '0');
  const args = [
    'batch_sop_v2.py',
    '--seq',
    normalizedSeq,
    '--preprocess-only',
    '--source-file',
    resolveNovelSourceFileForPython(sourceFile),
  ];
  appendVideoLayoutArgs(args, layout);
  const result = await runProcessCapture({
    cwd: templateDir,
    args,
    env: mergeNovelVideoPythonEnv(runtimeEnv(), sourceFile),
    onStdout: (text) => {
      if (task) appendTaskLog(task, text);
    },
    onStderr: (text) => {
      if (task) appendTaskLog(task, text);
    },
  });
  const combined = `${result.stderr}\n${result.stdout}`.trim();
  const parsed = parsePreprocessJsonFromOutput(result.stdout, result.stderr);
  if (result.code !== 0) {
    throw new Error(formatPreprocessFailureMessage(parsed, combined, result.code));
  }
  if (!parsed) {
    throw new Error(
      combined.slice(0, 800) || '正文预处理已结束，但无法从输出中解析结果 JSON，请检查 batch_sop_v2 日志',
    );
  }
  return parsed;
}

export async function listBatchSopTaskNosAsync(
  seq: string,
  sourceFile: string,
  layout?: VideoLayoutPayload,
  task?: RuntimeTask,
): Promise<number[]> {
  const normalizedSeq = String(seq || '').trim().padStart(3, '0');
  const args = [
    'batch_sop_v2.py',
    '--seq',
    normalizedSeq,
    '--list-tasks-json',
    '--source-file',
    resolveNovelSourceFileForPython(sourceFile),
  ];
  appendVideoLayoutArgs(args, layout);
  const result = await runProcessCapture({
    cwd: templateDir,
    args,
    env: mergeNovelVideoPythonEnv(runtimeEnv(), sourceFile),
    onStdout: (text) => {
      if (task) appendTaskLog(task, text);
    },
    onStderr: (text) => {
      if (task) appendTaskLog(task, text);
    },
  });
  const errText = result.stderr.trim();
  const outText = result.stdout.trim();
  if (result.code !== 0) {
    throw new Error(errText || outText || `枚举任务失败，退出码 ${result.code}`);
  }
  const lastLine = outText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .pop();
  let data: { taskNos?: number[]; error?: string };
  try {
    data = JSON.parse(lastLine || '{}') as { taskNos?: number[]; error?: string };
  } catch {
    throw new Error(`无法解析任务列表 JSON：${(lastLine || '').slice(0, 200)}`);
  }
  if (data.error) {
    throw new Error(data.error);
  }
  const nos = data.taskNos;
  if (!Array.isArray(nos) || nos.length === 0) {
    throw new Error('当前小说没有可制作的成片任务（正文或章节可能未通过校验）');
  }
  return nos.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n >= 1);
}

function createRuntimeTask(options: ScriptTaskOptions, status: RuntimeTaskState): RuntimeTask {
  const id = `job_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const task: RuntimeTask = {
    id,
    title: options.title,
    bookTitle: options.bookTitle || '本地脚本任务',
    chapterTitle: options.chapterTitle || '-',
    platform: options.platform,
    status,
    progress: status === 'Pending' ? 0 : 5,
    category: options.category || '本地任务',
    createdAt: nowText(),
    kind: options.kind || 'script',
    parentTaskId: options.parentTaskId,
    creatorAccountId: options.creatorAccountId,
    creatorUsername: options.creatorUsername,
    creatorNickname: options.creatorNickname,
    logs: [],
  };
  return task;
}

function resolveRenderedOutputFileFromLogs(task: RuntimeTask): string | null {
  const flat = (task.logs || []).join('').replace(/\r\n/g, '\n');
  const matches = Array.from(flat.matchAll(/输出:\s*([^\n\r]+\.mp4)/g));
  const latest = matches[matches.length - 1]?.[1]?.trim();
  if (!latest) return null;
  const targetName = path.basename(latest);
  if (!targetName) return null;
  const candidates = walkFiles(outputDir, new Set(['.mp4']))
    .filter((file) => path.basename(file) === targetName)
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidates[0] || null;
}

function attachRenderedOutput(task: RuntimeTask) {
  const file = resolveRenderedOutputFileFromLogs(task);
  if (!file) return;
  task.output = file;
  const relative = path.relative(outputDir, file);
  task.videoUrl = `/api/videos/${base64UrlEncode(relative)}/download`;
}

function taskElapsedMs(task: RuntimeTask) {
  const startedMs = Date.parse(task.startedAt || task.createdAt || '');
  return Number.isFinite(startedMs) ? Math.max(0, Date.now() - startedMs) : undefined;
}

function runScriptTask(task: RuntimeTask, options: ScriptTaskOptions, onDone?: () => void) {
  const taskStartMs = Date.now();
  task.status = 'Rendering';
  task.progress = Math.max(task.progress, 5);
  task.startedAt = nowText();
  appendTaskLog(task, `[${nowText()}] 开始执行：${options.args.join(' ')}`);
  syncRuntimeTasks({ task, type: 'updated', message: '任务开始执行' });
  const child = spawn(options.command || 'python3', options.args, {
    cwd: options.cwd,
    env: options.novelSourceFile
      ? mergeNovelVideoPythonEnv(runtimeEnv(), options.novelSourceFile)
      : runtimeEnv(),
  });

  const progressTimer = setInterval(() => {
    if (task.status !== 'Rendering') return;
    task.progress = Math.min(95, task.progress + 2);
    persistRuntimeTaskSnapshot(runtimeTasks);
  }, 3000);

  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    appendTaskLog(task, text);
    applyObservedProgressFromLog(task, text);
  });

  child.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    appendTaskLog(task, text);
    applyObservedProgressFromLog(task, text);
  });

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    clearInterval(progressTimer);
    onDone?.();
  };

  child.on('error', (error) => {
    task.status = 'Failed';
    task.progress = 100;
    task.failureCode = error.message;
    task.completedAt = nowText();
    task.elapsedMs = Date.now() - taskStartMs;
    syncRuntimeTasks({ task, type: 'failed', message: error.message });
    finish();
  });

  child.on('close', (code) => {
    task.status = code === 0 ? 'Completed' : 'Failed';
    task.progress = 100;
    task.completedAt = nowText();
    task.elapsedMs = Date.now() - taskStartMs;
    if (code !== 0) {
      task.failureCode = scriptExitFailureMessage(task, code);
    }
    if (task.kind === 'render' && code === 0) {
      attachRenderedOutput(task);
      invalidateOutputVideoIndex();
    }
    if (code === 0 && isAutoAiChapterOnImportEnabled() && (options.args || [])[0] === 'download_selected_books.py') {
      const out = parseOutputDirFromScriptArgs(options.args || []);
      const n = countBookIdArgsInScriptArgs(options.args || []);
      if (out && n > 0) {
        const newFiles = findNewlyWrittenNovelsInOutputDir(out, taskStartMs, n);
        for (const f of newFiles) {
          scheduleAutoAiChapterAfterImport(f, '番茄存库');
        }
      }
    }
    syncRuntimeTasks({
      task,
      type: code === 0 ? 'completed' : 'failed',
      message: code === 0 ? '任务执行完成' : (task.failureCode || `Exited with code ${code ?? -1}`),
    });
    finish();
  });
}

export function startScriptTask(options: ScriptTaskOptions) {
  const task = createRuntimeTask(options, 'Rendering');
  runtimeTasks.unshift(task);
  syncRuntimeTasks({ task, type: 'created', message: options.title });
  runScriptTask(task, options);
  return task;
}

function formatAiChapterTaskFailure(result: Extract<AiNovelJsonResult, { ok: false }>): string {
  if (Array.isArray(result.validationErrors) && result.validationErrors.length > 0) {
    return `AI 切章未通过校验：${result.validationErrors.map((item) => item.message).join('；')}`;
  }
  return result.error || 'AI 切章失败';
}

function applyAiChapterObservedProgressFromLog(task: RuntimeTask, text: string) {
  const lines = String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const chunkSummary = line.match(/📦\s*分块：(\d+)/);
    if (chunkSummary) {
      task.progress = Math.max(task.progress, 12);
      continue;
    }
    const chunkStart = line.match(/🔍\s*第\s*(\d+)\/(\d+)\s*块/);
    if (chunkStart) {
      const current = Number(chunkStart[1] || 0);
      const total = Math.max(1, Number(chunkStart[2] || 1));
      const ratio = Math.max(0, Math.min((current - 1) / total, 1));
      task.progress = Math.max(task.progress, 15 + Math.round(ratio * 65));
      continue;
    }
    const chunkDone = line.match(/✅\s*第\s*(\d+)\/(\d+)\s*块完成/);
    if (chunkDone) {
      const current = Number(chunkDone[1] || 0);
      const total = Math.max(1, Number(chunkDone[2] || 1));
      const ratio = Math.max(0, Math.min(current / total, 1));
      task.progress = Math.max(task.progress, 20 + Math.round(ratio * 65));
      continue;
    }
    if (line.includes('🧩 已完成所有分块')) {
      task.progress = Math.max(task.progress, 88);
      continue;
    }
    if (line.includes('🧼 合并完成')) {
      task.progress = Math.max(task.progress, 92);
      continue;
    }
    if (line.includes('🧪 开始硬校验')) {
      task.progress = Math.max(task.progress, 96);
      continue;
    }
    if (line.includes('🎉 硬校验通过')) {
      task.progress = Math.max(task.progress, 98);
    }
  }
}

function applyAiRewriteObservedProgressFromLog(task: RuntimeTask, text: string) {
  const lines = String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const chunkSummary = line.match(/📦\s*改写分段：(\d+)/);
    if (chunkSummary) {
      task.progress = Math.max(task.progress, 12);
      continue;
    }
    const chunkStart = line.match(/🔍\s*正在改写第\s*(\d+)\/(\d+)\s*段/);
    if (chunkStart) {
      const current = Number(chunkStart[1] || 0);
      const total = Math.max(1, Number(chunkStart[2] || 1));
      const ratio = Math.max(0, Math.min((current - 1) / total, 1));
      task.progress = Math.max(task.progress, 15 + Math.round(ratio * 70));
      continue;
    }
    const chunkDone = line.match(/✅\s*第\s*(\d+)\/(\d+)\s*段改写完成/);
    if (chunkDone) {
      const current = Number(chunkDone[1] || 0);
      const total = Math.max(1, Number(chunkDone[2] || 1));
      const ratio = Math.max(0, Math.min(current / total, 1));
      task.progress = Math.max(task.progress, 20 + Math.round(ratio * 72));
    }
  }
}

function getAiRewriteQueueKey(originalFile: string, templateId: string) {
  return `${path.resolve(originalFile)}::${String(templateId || '').trim()}`;
}

function getAiChapterQueueKey(sourceFile: string) {
  return path.resolve(sourceFile);
}

export function enqueueAiChapterTask(options: AiChapterTaskOptions): { task: RuntimeTask; deduped: boolean } {
  const key = getAiChapterQueueKey(options.sourceFile);
  const existing = aiChapterQueuedByFile.get(key);
  if (existing && (existing.status === 'Pending' || existing.status === 'Rendering')) {
    return { task: existing, deduped: true };
  }

  const task = createRuntimeTask(
    {
      title: options.title,
      bookTitle: options.bookTitle,
      chapterTitle: '全文切章',
      category: 'AI切章队列',
      kind: 'script',
      platform: '本地',
      cwd: templateDir,
      args: [],
    },
    'Pending',
  );
  runtimeTasks.unshift(task);
  aiChapterQueuedByFile.set(key, task);
  aiChapterTaskQueue.push({ task, options });
  syncRuntimeTasks({ task, type: 'created', message: options.title });
  runNextAiChapterTask();
  return { task, deduped: false };
}

async function runAiChapterTask(task: RuntimeTask, options: AiChapterTaskOptions) {
  const owner = `manual-ai-chapter:${task.id}`;
  const sourceFile = options.sourceFile;
  const preparedTitle = options.bookTitle || path.basename(sourceFile);

  const finish = (status: 'Completed' | 'Failed', message: string) => {
    task.status = status;
    task.progress = 100;
    task.completedAt = nowText();
    if (status === 'Failed') {
      task.failureCode = message;
      appendTaskLog(task, `[${nowText()}] AI 切章失败：${message}`);
      syncRuntimeTasks({ task, type: 'failed', message });
      return;
    }
    appendTaskLog(task, `[${nowText()}] AI 切章完成：${message}`);
    syncRuntimeTasks({ task, type: 'completed', message });
  };

  task.status = 'Rendering';
  task.progress = Math.max(task.progress, 5);
  appendTaskLog(task, `[${nowText()}] 已开始处理：${preparedTitle}`);
  appendTaskLog(task, `[${nowText()}] 源文件：${sourceFile}`);
  syncRuntimeTasks({ task, type: 'updated', message: 'AI 切章开始执行' });

  try {
    const acquired = await waitForAiChapterLock(sourceFile, owner, { timeoutMs: 10 * 60 * 1000, retryMs: 1000 });
    if (!acquired) {
      throw new Error('该书正在被另一条 AI 切章流程占用，等待超时，请稍后重试');
    }

    if (!fs.existsSync(sourceFile)) {
      throw new Error('源文件已不存在，无法继续 AI 切章');
    }
    const raw = fs.readFileSync(sourceFile, 'utf-8');
    if (!String(raw).trim()) {
      throw new Error('该文件无正文');
    }

    const prepared = prepareNovelTextForAiChapter(raw);
    if (!prepared.text.trim()) {
      throw new Error('该文件在净化后无可切章正文');
    }

    task.progress = Math.max(task.progress, 10);
    persistRuntimeTaskSnapshot(runtimeTasks);

    appendTaskLog(
      task,
      `[${nowText()}] 已净化正文：原文 ${raw.length.toLocaleString('zh-CN')} 字，可切章正文 ${prepared.text.length.toLocaleString('zh-CN')} 字`,
    );

    const result = await runAiNovelChapterOnTextAsync(prepared.text, {
      onStderr: (text) => {
        appendTaskLog(task, text);
        applyAiChapterObservedProgressFromLog(task, text);
        persistRuntimeTaskSnapshot(runtimeTasks);
      },
    });
    if (result.ok === false) {
      throw new Error(formatAiChapterTaskFailure(result));
    }

    const quality = assessAiChapterOutputQuality(prepared.text, result.text, prepared.plainTextLength);
    if (!quality.ok) {
      appendTaskLog(
        task,
        `[${nowText()}] AI 切章校验告警：${quality.issues.join('；')}；已按可用结果继续生成章节 sidecar`,
      );
    }

    buildAndWriteAiChaptersSidecar(sourceFile, result.text.replace(/^\uFEFF/, ''));
    try {
      writeAiChapterMarker(sourceFile);
    } catch (error) {
      appendTaskLog(task, `[${nowText()}] AI 切章标记写入失败（已忽略）：${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      invalidateNovelPathIndex();
    } catch {
      /* ignore */
    }

    finish(
      'Completed',
      quality.ok
        ? `已生成 AI 章节 sidecar，共 ${quality.sectionCount} 节，识别到 ${quality.chapterNos.length} 个可制作章号`
        : `已生成 AI 章节 sidecar（带校验告警），共 ${quality.sectionCount} 节，识别到 ${quality.chapterNos.length} 个可制作章号`,
    );
  } catch (error) {
    finish('Failed', error instanceof Error ? error.message : 'AI 切章失败');
  } finally {
    releaseAiChapterLock(sourceFile, owner);
  }
}

function runNextAiChapterTask() {
  if (isAiChapterTaskQueueRunning) return;
  const next = aiChapterTaskQueue.shift();
  if (!next) return;

  isAiChapterTaskQueueRunning = true;
  runAiChapterTask(next.task, next.options).finally(() => {
    aiChapterQueuedByFile.delete(getAiChapterQueueKey(next.options.sourceFile));
    isAiChapterTaskQueueRunning = false;
    runNextAiChapterTask();
  });
}

export function enqueueAiRewriteTask(options: AiRewriteTaskOptions): { task: RuntimeTask; deduped: boolean } {
  const key = getAiRewriteQueueKey(options.originalFile, options.templateId);
  const existing = aiRewriteQueuedByKey.get(key);
  if (existing && (existing.status === 'Pending' || existing.status === 'Rendering')) {
    return { task: existing, deduped: true };
  }

  const task = createRuntimeTask(
    {
      title: options.title,
      bookTitle: options.bookTitle,
      chapterTitle: options.templateName || 'AI 改写',
      category: 'AI改写队列',
      kind: 'script',
      platform: '本地',
      cwd: templateDir,
      args: [],
    },
    'Pending',
  );
  runtimeTasks.unshift(task);
  aiRewriteQueuedByKey.set(key, task);
  aiRewriteTaskQueue.push({ task, options });
  syncRuntimeTasks({ task, type: 'created', message: options.title });
  runNextAiRewriteTask();
  return { task, deduped: false };
}

async function runAiRewriteTask(task: RuntimeTask, options: AiRewriteTaskOptions) {
  const originalFile = path.resolve(options.originalFile);
  const finish = (status: 'Completed' | 'Failed', message: string) => {
    task.status = status;
    task.progress = 100;
    task.completedAt = nowText();
    if (status === 'Failed') {
      task.failureCode = message;
      appendTaskLog(task, `[${nowText()}] AI 改写失败：${message}`);
      syncRuntimeTasks({ task, type: 'failed', message });
      return;
    }
    appendTaskLog(task, `[${nowText()}] AI 改写完成：${message}`);
    syncRuntimeTasks({ task, type: 'completed', message });
  };

  task.status = 'Rendering';
  task.progress = Math.max(task.progress, 5);
  appendTaskLog(task, `[${nowText()}] 已开始处理：${options.bookTitle}`);
  appendTaskLog(task, `[${nowText()}] 模板：${options.templateName}（${options.templateId}）`);
  appendTaskLog(task, `[${nowText()}] 源文件：${originalFile}`);
  syncRuntimeTasks({ task, type: 'updated', message: 'AI 改写开始执行' });

  try {
    if (!fs.existsSync(originalFile)) {
      throw new Error('原始正文文件已不存在，无法继续改写');
    }
    const originalContent = fs.readFileSync(originalFile, 'utf-8').replace(/^\uFEFF/, '');
    if (!originalContent.trim()) {
      throw new Error('该文件无正文');
    }

    const { header, body } = splitNovelHeaderAndBody(originalContent);
    if (!body.trim()) {
      throw new Error('未识别到可改写的正文主体');
    }
    appendTaskLog(
      task,
      `[${nowText()}] 已识别正文主体：头部 ${header.length.toLocaleString('zh-CN')} 字，正文 ${body.length.toLocaleString('zh-CN')} 字`,
    );
    task.progress = Math.max(task.progress, 10);
    persistRuntimeTaskSnapshot(runtimeTasks);

    const rewriteResult = await runAiNovelRewrite(
      {
        templateName: options.templateName,
        prompt: options.prompt,
        bodyText: body,
      },
      {
        onProgress: (message) => {
          appendTaskLog(task, message);
          applyAiRewriteObservedProgressFromLog(task, message);
          persistRuntimeTaskSnapshot(runtimeTasks);
        },
      },
    );
    if (rewriteResult.ok === false) {
      throw new Error(rewriteResult.error || 'AI 改写失败');
    }

    const rewrittenBody = String(rewriteResult.text || '').trim();
    if (!rewrittenBody) {
      throw new Error('AI 改写返回空正文');
    }

    const finalContent = header ? `${header.trimEnd()}\n\n${rewrittenBody}` : rewrittenBody;
    const existingRewrite = readAiRewriteMeta(originalFile);
    const previousRewrite = writeAiRewriteForNovelTxt(originalFile, {
      content: finalContent,
      templateId: options.templateId,
      templateName: options.templateName,
      prompt: options.prompt,
      preserveCreatedAt: existingRewrite?.createdAt,
    });
    invalidateNovelPathIndex();
    finish(
      'Completed',
      `已生成 AI 改写版正文，共 ${rewrittenBody.length.toLocaleString('zh-CN')} 字，最近更新 ${previousRewrite.updatedAt}`,
    );
  } catch (error) {
    finish('Failed', error instanceof Error ? error.message : 'AI 改写失败');
  }
}

function runNextAiRewriteTask() {
  if (isAiRewriteTaskQueueRunning) return;
  const next = aiRewriteTaskQueue.shift();
  if (!next) return;

  isAiRewriteTaskQueueRunning = true;
  runAiRewriteTask(next.task, next.options).finally(() => {
    aiRewriteQueuedByKey.delete(getAiRewriteQueueKey(next.options.originalFile, next.options.templateId));
    isAiRewriteTaskQueueRunning = false;
    runNextAiRewriteTask();
  });
}

function runNextVideoTask() {
  while (activeRenderTaskCount < MAX_CONCURRENT_RENDER_TASKS) {
    const next = videoTaskQueue.shift();
    if (!next) return;
    activeRenderTaskCount += 1;
    runScriptTask(next.task, next.options, () => {
      activeRenderTaskCount = Math.max(0, activeRenderTaskCount - 1);
      runNextVideoTask();
    });
  }
}

function enqueueVideoTask(options: ScriptTaskOptions) {
  const queueState = getRenderQueueState();
  if (queueState.pending >= queueState.pendingLimit) {
    throw new Error(
      `当前渲染排队已满（等待 ${queueState.pending}/${queueState.pendingLimit}，执行中 ${queueState.active}/${queueState.activeLimit}），请稍后再试。`,
    );
  }
  const task = createRuntimeTask({ ...options, kind: options.kind || 'render' }, 'Pending');
  runtimeTasks.unshift(task);
  videoTaskQueue.push({ task, options });
  syncRuntimeTasks({ task, type: 'created', message: options.title });
  runNextVideoTask();
  return task;
}

function monitorVideoBookChildren(parentTask: RuntimeTask, childTasks: RuntimeTask[]) {
  if (childTasks.length === 0) {
    parentTask.status = 'Failed';
    parentTask.progress = 100;
    parentTask.failureCode = '未生成任何子任务';
    parentTask.completedAt = nowText();
    bumpTaskStream();
    return;
  }

  appendTaskLog(parentTask, `[${nowText()}] 已拆分 ${childTasks.length} 个渲染子任务，开始进入渲染队列`);
  parentTask.childTaskIds = childTasks.map((task) => task.id);
  syncRuntimeTasks({ task: parentTask, type: 'updated', message: `已拆分 ${childTasks.length} 个子任务` });
  const timer = setInterval(() => {
    const completedCount = childTasks.filter((t) => t.status === 'Completed').length;
    const failedCount = childTasks.filter((t) => t.status === 'Failed').length;
    const finishedCount = completedCount + failedCount;
    const averageProgress = Math.round(
      childTasks.reduce((sum, t) => sum + (t.progress || 0), 0) / childTasks.length,
    );

    if (finishedCount === childTasks.length) {
      clearInterval(timer);
      parentTask.progress = 100;
      parentTask.completedAt = nowText();
      parentTask.elapsedMs = taskElapsedMs(parentTask);
      if (failedCount > 0) {
        parentTask.status = 'Failed';
        parentTask.failureCode = `${failedCount}/${childTasks.length} 个子任务失败`;
        appendTaskLog(parentTask, `[${nowText()}] 子任务执行结束：成功 ${completedCount}，失败 ${failedCount}`);
        syncRuntimeTasks({ task: parentTask, type: 'failed', message: parentTask.failureCode });
        return;
      }

      parentTask.status = 'Completed';
      appendTaskLog(parentTask, `[${nowText()}] 子任务执行结束：${completedCount} 个子任务全部成功`);
      syncRuntimeTasks({ task: parentTask, type: 'completed', message: '全部子任务成功' });
      return;
    }

    parentTask.progress = Math.max(25, Math.min(99, 25 + Math.round(averageProgress * 0.75)));
    persistRuntimeTaskSnapshot(runtimeTasks);
  }, 1500);
}

export async function runVideoBookTask(task: RuntimeTask, options: VideoBookTaskOptions) {
  task.status = 'Rendering';
  task.progress = Math.max(task.progress, 5);
  task.startedAt = nowText();
  appendTaskLog(task, `[${nowText()}] 开始准备视频任务：${options.matchedNovel.title}`);

  try {
    const sourceFile =
      options.contentSource === 'rewrite'
        ? (options.matchedNovel.renderFile || options.matchedNovel.file)
        : options.matchedNovel.file;
    let taskNos = await listBatchSopTaskNosAsync(
      options.matchedNovel.seq,
      sourceFile,
      options.layout,
      task,
    );
    const explicitChapterNos = Array.isArray(options.chapterNos)
      ? Array.from(
          new Set(
            options.chapterNos
              .map((value) => Math.floor(Number(value)))
              .filter((value) => Number.isFinite(value) && value >= 1),
          ),
        ).sort((a, b) => a - b)
      : [];
    if (explicitChapterNos.length > 0) {
      const availableSet = new Set(taskNos);
      const missing = explicitChapterNos.filter((no) => !availableSet.has(no));
      if (missing.length > 0) {
        throw new Error(`所选章节不可制作或不存在：${missing.map((no) => `第${String(no).padStart(2, '0')}章`).join('、')}`);
      }
      taskNos = explicitChapterNos;
    }
    const cap = options.maxRenderTasks;
    if (explicitChapterNos.length === 0 && typeof cap === 'number' && Number.isFinite(cap) && cap >= 1) {
      const n = Math.min(taskNos.length, Math.floor(cap));
      taskNos = taskNos.slice(0, n);
    }
    task.progress = 12;
    const chapterHint = explicitChapterNos.length > 0
      ? `（已按勾选章节入队：${explicitChapterNos.map((no) => String(no).padStart(2, '0')).join('、')}）`
      : (cap != null && Number.isFinite(cap) ? `（按每书上限 ${Math.floor(cap)} 个入队）` : '');
    appendTaskLog(
      task,
      `[${nowText()}] 已识别 ${taskNos.length} 个成片任务${chapterHint}，开始正文预处理`,
    );

    const prep = await runBatchSopPreprocessOnlyAsync(
      options.matchedNovel.seq,
      sourceFile,
      options.layout,
      task,
    );
    task.progress = 24;
    const toRender = taskNos.filter((no) => {
      const row = prep.results.find((r) => r.chapter_no === no);
      return row?.success === true;
    });
    if (toRender.length === 0) {
      const detail = prep.results
        .map((r) => `第${r.chapter_no}章: ${(r.msg || '未通过').trim()}`)
        .join('；');
      throw new Error(
        `预处理后没有可入队的章节。${detail ? `（${detail}）` : ''}`.trim(),
      );
    }
    if (toRender.length < taskNos.length) {
      const skipped = taskNos.filter((no) => !toRender.includes(no));
      appendTaskLog(
        task,
        `[${nowText()}] 共 ${taskNos.length} 章参与预处理，其中 ${skipped.length} 章未通过（已跳过）：${skipped.join('、')}`,
      );
    }
    appendTaskLog(task, `[${nowText()}] 正文预处理完成，为 ${toRender.length} 个章节写入渲染队列`);
    const renderQueueState = getRenderQueueState();
    if (renderQueueState.pending + toRender.length > renderQueueState.pendingLimit) {
      throw new Error(
        `当前渲染排队过多（等待 ${renderQueueState.pending}/${renderQueueState.pendingLimit}，执行中 ${renderQueueState.active}/${renderQueueState.activeLimit}），本次需要新增 ${toRender.length} 个渲染任务，请稍后再试。`,
      );
    }

    const materialPlan = buildNovelRenderMaterialPlan(options, toRender.length);
    appendTaskLog(
      task,
      `[${nowText()}] 本书素材锁定：` +
        `风格=${materialPlan.styleCategory || '未识别'}；` +
        `背景=${materialPlan.backgroundName || (typeof materialPlan.backgroundId === 'string' ? materialPlan.backgroundId : '脚本内随机')}；` +
        `顶层图=${materialPlan.topLayerName || (materialPlan.topLayerId === null ? '禁用' : typeof materialPlan.topLayerId === 'string' ? materialPlan.topLayerId : '脚本内随机')}；` +
        `尾帧=${materialPlan.endFrameName || (materialPlan.endFrameId === null ? '禁用' : typeof materialPlan.endFrameId === 'string' ? materialPlan.endFrameId : '脚本内随机')}；` +
        `BGM=${materialPlan.bgmNames.length > 0 ? materialPlan.bgmNames.join('、') : (typeof options.bgmId === 'string' ? options.bgmId : '脚本内随机')}`,
    );

    const childTasks = toRender.map((no, index) =>
      enqueueVideoTask({
        title: `视频生产：${options.matchedNovel.title} · 任务${String(no).padStart(2, '0')}`,
      cwd: templateDir,
      args: buildVideoTaskArgs(options.matchedNovel.seq, {
          backgroundId: materialPlan.backgroundId,
          topLayerId: materialPlan.topLayerId,
          endFrameId: materialPlan.endFrameId,
          bgmId:
            options.bgmId === undefined
              ? (materialPlan.bgmIds[index] ?? materialPlan.bgmIds[materialPlan.bgmIds.length - 1] ?? undefined)
              : options.bgmId,
          layout: options.layout,
          onlyChapter: no,
          renderOnly: true,
          sourceFile,
        }),
        bookTitle: options.matchedNovel.title,
        chapterTitle: options.chapterTitle
          ? `${options.chapterTitle} · 任务${String(no).padStart(2, '0')}`
          : `任务${String(no).padStart(2, '0')}`,
        category: options.renderCategory,
      platform: options.platform,
      novelSourceFile: sourceFile,
      parentTaskId: task.id,
      creatorAccountId: options.creatorAccountId,
      creatorUsername: options.creatorUsername,
      creatorNickname: options.creatorNickname,
    }),
  );

    monitorVideoBookChildren(task, childTasks);
  } catch (error) {
    task.status = 'Failed';
    task.progress = 100;
    task.failureCode = error instanceof Error ? error.message : '视频任务准备失败';
    task.completedAt = nowText();
    task.elapsedMs = taskElapsedMs(task);
    appendTaskLog(task, `[${nowText()}] 视频任务准备失败：${task.failureCode}`);
    syncRuntimeTasks({ task, type: 'failed', message: task.failureCode });
  }
}

function runNextVideoBookTask() {
  while (activeVideoBookTaskCount < MAX_CONCURRENT_VIDEO_BOOK_TASKS) {
    const next = videoBookTaskQueue.shift();
    if (!next) return;
    activeVideoBookTaskCount += 1;
    runVideoBookTask(next.task, next.options).finally(() => {
      activeVideoBookTaskCount = Math.max(0, activeVideoBookTaskCount - 1);
      runNextVideoBookTask();
    });
  }
}

function formatCompositeBookTitle(
  baseTitle: string,
  chapterNos: number[] | undefined,
) {
  const n = Array.isArray(chapterNos) ? chapterNos.length : 0;
  if (n <= 1) {
    return baseTitle;
  }
  const label = chapterNos!
    .map((no) => `第${String(no).padStart(2, '0')}章`)
    .join('、');
  return `${baseTitle}（已选 ${n} 章：${label}；预处理完将各显示为独立任务）`;
}

export function enqueueVideoBookTask(options: VideoBookTaskOptions) {
  const queueState = getVideoBookQueueState();
  if (queueState.pending >= queueState.pendingLimit) {
    throw new Error(
      `当前视频预处理排队已满（等待 ${queueState.pending}/${queueState.pendingLimit}，执行中 ${queueState.active}/${queueState.activeLimit}），请稍后再试。`,
    );
  }
  const displayTitle = formatCompositeBookTitle(
    options.title,
    options.chapterNos,
  );
  const task = createRuntimeTask(
    {
      title: displayTitle,
      cwd: templateDir,
      args: [],
      kind: 'composite',
      bookTitle: options.matchedNovel.title,
      chapterTitle: options.chapterTitle || '等待拆分',
      platform: options.platform,
      category: options.queueCategory,
      creatorAccountId: options.creatorAccountId,
      creatorUsername: options.creatorUsername,
      creatorNickname: options.creatorNickname,
    },
    'Pending',
  );
  runtimeTasks.unshift(task);
  videoBookTaskQueue.push({ task, options });
  syncRuntimeTasks({ task, type: 'created', message: options.title });
  runNextVideoBookTask();
  return task;
}

export function listRuntimeTasks(ids?: string[]) {
  let pool = runtimeTasks;
  if (ids && ids.length > 0) {
    const wanted = new Set(ids);
    pool = runtimeTasks.filter((t) => wanted.has(t.id));
  }
  return [...pool].sort((a, b) => videoTaskRecencyMs(b) - videoTaskRecencyMs(a));
}

/** 是否有任意进行中的本地脚本 / 视频任务（用于 SSE 心跳推送给任务列表等） */
export function getHasActiveRuntimeWork() {
  return runtimeTasks.some((t) => t.status === 'Pending' || t.status === 'Rendering');
}

export function listVideoTasks() {
  const completedRuntimeByOutput = new Map(
    runtimeTasks
      .filter((task) => task.status === 'Completed' && task.kind === 'render' && task.output)
      .map((task) => [path.resolve(String(task.output)), task]),
  );
  const completed = listIndexedOutputVideos().map((entry) => {
    const file = String((entry as { file?: string }).file || '');
    const matchedRuntime = file ? completedRuntimeByOutput.get(path.resolve(file)) : undefined;
    if (!matchedRuntime) return entry;
    return {
      ...entry,
      startedAt: matchedRuntime.startedAt,
      elapsedMs: matchedRuntime.elapsedMs,
      creatorAccountId: matchedRuntime.creatorAccountId,
      creatorUsername: matchedRuntime.creatorUsername,
      creatorNickname: matchedRuntime.creatorNickname,
    };
  });

  const runtimeVideoTasks = runtimeTasks
    .filter((task) => {
      const isVideoTask =
        task.kind === 'render' ||
        task.kind === 'composite' ||
        task.title.startsWith('视频生产：') ||
        String(task.category || '').includes('视频');
      if (!isVideoTask) return false;
      return task.status !== 'Completed';
    })
    .filter((task) => {
      // 多章时父任务仅负责预处理与汇总；子渲染任务入队后列表只显示各章，避免只看见一条「总任务」
      if (
        task.kind === 'composite' &&
        Array.isArray(task.childTaskIds) &&
        task.childTaskIds.length > 0
      ) {
        return false;
      }
      return true;
    })
    .map((task) => ({
      ...task,
      logs: Array.isArray(task.logs) ? task.logs.slice(-40) : [],
    }));

  const merged = [...runtimeVideoTasks, ...completed];
  merged.sort((a, b) => videoTaskRecencyMs(b) - videoTaskRecencyMs(a));
  return merged;
}

export function deleteVideoTasks(ids: string[]) {
  const uniqueIds = Array.from(new Set(ids.map((id) => String(id || '').trim()).filter(Boolean)));
  const wanted = new Set(uniqueIds);
  const outputResult = deleteIndexedOutputVideos(uniqueIds);
  const deletedIds = new Set(outputResult.deleted.map((entry) => entry.id));
  const skippedActive: RuntimeTask[] = [];
  const deletedRuntime: RuntimeTask[] = [];

  for (let index = runtimeTasks.length - 1; index >= 0; index -= 1) {
    const task = runtimeTasks[index];
    if (!wanted.has(task.id) || deletedIds.has(task.id)) continue;
    if (task.status === 'Pending' || task.status === 'Rendering') {
      skippedActive.push(task);
      continue;
    }
    deletedRuntime.push(task);
    runtimeTasks.splice(index, 1);
    deletedIds.add(task.id);
  }

  if (outputResult.deleted.length > 0 || deletedRuntime.length > 0) {
    syncRuntimeTasks();
  } else {
    bumpTaskStream();
  }

  return {
    deleted: deletedIds.size,
    deletedIds: Array.from(deletedIds),
    deletedFiles: outputResult.deleted.map((entry) => entry.file),
    deletedRuntimeTaskIds: deletedRuntime.map((task) => task.id),
    skippedActive: skippedActive.map((task) => ({ id: task.id, title: task.title, status: task.status })),
    errors: outputResult.errors,
  };
}
