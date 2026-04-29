import fs from 'fs';
import path from 'path';
import { outputDir, outputVideoIndexStoreFile, paths } from './config';
import { walkFiles, base64UrlEncode, safeRelative, writeJsonFileAtomicSync } from './lib/fsutil';
import { localDateTimeText, videoTaskRecencyMs } from './lib/time';
import { parseVideoFilenameInfo } from './novels';
import { findPlatformByNovelSeqIndexed } from './novelPathIndex';
import type { ProductionTask } from '../shared/types';

interface OutputVideoEntry extends ProductionTask {
  file: string;
  relative: string;
  size: number;
  mtimeMs: number;
}

interface OutputVideoIndexStore {
  version: 1;
  entries: OutputVideoEntry[];
}

let videoCache: OutputVideoIndexStore | null = null;

function storePath() {
  return path.join(paths.localStateDir, outputVideoIndexStoreFile);
}

function ensureLocalStateDir() {
  fs.mkdirSync(paths.localStateDir, { recursive: true });
}

function readStore(): OutputVideoIndexStore {
  ensureLocalStateDir();
  const file = storePath();
  if (!fs.existsSync(file)) return { version: 1, entries: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (raw && raw.version === 1 && Array.isArray(raw.entries)) return raw as OutputVideoIndexStore;
  } catch {}
  return { version: 1, entries: [] };
}

function writeStore(store: OutputVideoIndexStore) {
  ensureLocalStateDir();
  writeJsonFileAtomicSync(storePath(), store);
}

function buildEntry(file: string): OutputVideoEntry | null {
  const videoInfo = parseVideoFilenameInfo(file);
  if (!videoInfo) return null;
  const stat = fs.statSync(file);
  const relative = path.relative(outputDir, file);
  const id = base64UrlEncode(relative);
  const bookTitle = videoInfo.title || path.basename(file, path.extname(file));
  const chapterTitle = videoInfo.chapter ? `片段 ${videoInfo.chapter}` : '-';
  const platform = findPlatformByNovelSeqIndexed(videoInfo.seq, bookTitle);
  return {
    id,
    file,
    relative,
    title: chapterTitle === '-' ? bookTitle : `${bookTitle} / ${chapterTitle}`,
    bookTitle,
    chapterTitle,
    platform,
    status: 'Completed',
    progress: 100,
    category: '本地成片',
    createdAt: localDateTimeText(stat.birthtime),
    completedAt: localDateTimeText(stat.mtime),
    videoUrl: `/api/videos/${id}/download`,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    kind: 'render',
  };
}

export function invalidateOutputVideoIndex() {
  videoCache = null;
}

export function listIndexedOutputVideos(): ProductionTask[] {
  const files = walkFiles(outputDir, new Set(['.mp4']))
    .filter((file) => !/\.(?:render|pause|final)\.mp4$/i.test(path.basename(file)));
  const store = videoCache || readStore();
  const prevByFile = new Map(store.entries.map((entry) => [entry.file, entry]));
  const nextEntries: OutputVideoEntry[] = [];
  for (const file of files) {
    const stat = fs.statSync(file);
    const existing = prevByFile.get(file);
    if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
      nextEntries.push(existing);
      continue;
    }
    const rebuilt = buildEntry(file);
    if (rebuilt) nextEntries.push(rebuilt);
  }
  const nextStore: OutputVideoIndexStore = { version: 1, entries: nextEntries };
  videoCache = nextStore;
  writeStore(nextStore);
  return [...nextEntries].sort((a, b) => videoTaskRecencyMs(b) - videoTaskRecencyMs(a));
}

export function deleteIndexedOutputVideos(ids: string[]) {
  const wanted = new Set(ids.map((id) => String(id || '').trim()).filter(Boolean));
  if (wanted.size === 0) return { deleted: [] as OutputVideoEntry[], errors: [] as Array<{ id: string; error: string }> };

  listIndexedOutputVideos();
  const store = videoCache || readStore();
  const nextEntries: OutputVideoEntry[] = [];
  const deleted: OutputVideoEntry[] = [];
  const errors: Array<{ id: string; error: string }> = [];

  for (const entry of store.entries) {
    if (!wanted.has(entry.id)) {
      nextEntries.push(entry);
      continue;
    }
    try {
      const resolved = safeRelative(outputDir, entry.file);
      if (fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
      deleted.push(entry);
    } catch (error) {
      nextEntries.push(entry);
      errors.push({ id: entry.id, error: error instanceof Error ? error.message : '删除失败' });
    }
  }

  const nextStore: OutputVideoIndexStore = { version: 1, entries: nextEntries };
  videoCache = nextStore;
  writeStore(nextStore);
  return { deleted, errors };
}
