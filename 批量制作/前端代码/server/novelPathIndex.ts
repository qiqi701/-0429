import fs from 'fs';
import path from 'path';
import { localNovelDir, novelIndexStoreFile, paths } from './config';
import { readAiChapterMarker } from './aiChapterMarker';
import { isAiRewriteGeneratedPath, readAiRewriteMeta, resolvePreferredNovelSourceFile } from './aiRewriteStorage';
import { walkFiles, fileExists, writeJsonFileAtomicSync } from './lib/fsutil';
import { localDateText, localDateTimeText, novelBookRecencyMs } from './lib/time';
import * as parsing from './parsing';
import type { TomatoNovel } from '../shared/types';
import type { LocalNovelMatch } from './types';

interface NovelIndexEntry {
  file: string;
  size: number;
  mtimeMs: number;
  sourceId: string;
  title: string;
  author: string;
  wordCount: number;
  chapterCount: number;
  categoryText: string;
  onShelfTime: string;
  firstSeen: string;
  latestUpdateTime: string;
  normTitle: string;
  seq: string;
  source: 'Fanqie' | 'QiMao' | 'Local';
  normalizedFilenameTitle: string;
}

interface NovelIndexStore {
  version: 1;
  entries: NovelIndexEntry[];
}

let lastSignature = '';
let indexEntries: NovelIndexEntry[] = [];
let bySourceId = new Map<string, NovelIndexEntry[]>();
let byTitleNorm = new Map<string, NovelIndexEntry[]>();

function storePath() {
  return path.join(paths.localStateDir, novelIndexStoreFile);
}

function ensureLocalStateDir() {
  fs.mkdirSync(paths.localStateDir, { recursive: true });
}

function isBackupPath(file: string) {
  return file.includes(`${path.sep}_qimao_full_batch_bak${path.sep}`) || isAiRewriteGeneratedPath(file);
}

function computeSignature(files: string[]): string {
  return files
    .map((f) => {
      if (!fileExists(f)) return `${f}:-1`;
      return `${f}:${fs.statSync(f).mtimeMs}`;
    })
    .sort()
    .join('\u0000');
}

function addToMap(map: Map<string, NovelIndexEntry[]>, key: string, entry: NovelIndexEntry) {
  const list = map.get(key) || [];
  list.push(entry);
  map.set(key, list);
}

function writeStore(store: NovelIndexStore) {
  ensureLocalStateDir();
  writeJsonFileAtomicSync(storePath(), store);
}

function readStore(): NovelIndexStore {
  ensureLocalStateDir();
  const file = storePath();
  if (!fs.existsSync(file)) return { version: 1, entries: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (raw && raw.version === 1 && Array.isArray(raw.entries)) {
      return raw as NovelIndexStore;
    }
  } catch {
    // ignore corrupted cache
  }
  return { version: 1, entries: [] };
}

function extractLocalNovelTimes(content: string, filename: string, source: 'Fanqie' | 'QiMao' | 'Local', stat: fs.Stats) {
  const statTime = localDateTimeText(stat.birthtimeMs ? stat.birthtime : stat.mtime);
  const importedAt = parsing.extractNovelImportedAt(content, statTime);
  const filenameShelfDate = parsing.deriveShelfDateFromFilename(filename, importedAt, '');
  const importedDate = parsing.extractDateOnly(importedAt, localDateText(stat.birthtimeMs ? stat.birthtime : stat.mtime));
  const onShelfTime = parsing.extractDateOnly(
    parsing.extractNovelOnShelfTime(content, ''),
    source === 'QiMao' ? (filenameShelfDate || importedDate) : (filenameShelfDate || importedDate),
  );

  return {
    onShelfTime,
    firstSeen: importedAt,
    latestUpdateTime: importedAt,
  };
}

function buildEntry(file: string): NovelIndexEntry | null {
  let content = '';
  try {
    content = fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }

  const stat = fs.statSync(file);
  const filenameInfo = parsing.parseNovelFilenameInfo(file);
  const filename = path.basename(file, path.extname(file));
  const fallbackTitle = filenameInfo
    ? filenameInfo.title
    : filename
        .replace(/^\d+_/, '')
        .replace(/_七猫新书_\d{4}-\d{2}-\d{2}$/, '')
        .replace(/_13k 以上新书_\d+$/, '')
        .replace(/_今日新书_\d+$/, '')
        .replace(/_手动选择_\d+$/, '');
  const title = parsing.firstMatch(content, /^《(.+?)》/m, fallbackTitle);
  const author = parsing.firstMatch(content, /^作者[:：]\s*(.+)$/m, '未知作者');
  const sourceId = parsing.extractNovelSourceId(content, filename);
  const source = parsing.inferNovelSource(content, filename);
  const bodyStart = content.indexOf('第1章');
  const body = bodyStart >= 0 ? content.slice(bodyStart) : content;
  const chapterCount = (content.match(/^第\s*\d+\s*章/gm) || []).length;
  const wordCount = parsing.extractNovelWordCount(content, Array.from(body.replace(/\s/g, '')).length);
  const { onShelfTime, firstSeen, latestUpdateTime } = extractLocalNovelTimes(content, filename, source, stat);
  const categoryText = parsing.extractNovelCategory(
    content,
    source === 'QiMao'
      ? '七猫中文/本地导入'
      : source === 'Local'
        ? '其他平台/手动导入'
        : '番茄小说/本地导入',
  );
  const normTitle = parsing.normalizeTitle(title);
  const normalizedFilenameTitle = filenameInfo ? parsing.normalizeTitle(filenameInfo.title) : '';
  return {
    file,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    sourceId,
    title,
    author,
    wordCount,
    chapterCount,
    categoryText,
    onShelfTime,
    firstSeen,
    latestUpdateTime,
    normTitle,
    seq: filenameInfo?.seq || '000',
    source,
    normalizedFilenameTitle,
  };
}

function rebuildMaps(entries: NovelIndexEntry[]) {
  bySourceId = new Map();
  byTitleNorm = new Map();
  for (const entry of entries) {
    if (entry.sourceId) {
      const key = parsing.normalizeSourceBookId(entry.sourceId);
      if (key) addToMap(bySourceId, key, entry);
    }
    if (entry.normTitle) addToMap(byTitleNorm, entry.normTitle, entry);
  }
  indexEntries = entries;
}

export function ensureNovelPathIndex() {
  const files = walkFiles(localNovelDir, new Set(['.txt'])).filter((f) => !isBackupPath(f));
  const sig = computeSignature(files);
  if (sig === lastSignature && indexEntries.length > 0) return;
  lastSignature = sig;

  const store = readStore();
  const prevByFile = new Map(store.entries.map((entry) => [entry.file, entry]));
  const entries: NovelIndexEntry[] = [];

  for (const file of files) {
    const stat = fs.statSync(file);
    const existing = prevByFile.get(file);
    if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
      entries.push(existing);
      continue;
    }
    const rebuilt = buildEntry(file);
    if (rebuilt) entries.push(rebuilt);
  }

  const nextStore: NovelIndexStore = { version: 1, entries };
  writeStore(nextStore);
  rebuildMaps(entries);
}

export function invalidateNovelPathIndex() {
  lastSignature = '';
  indexEntries = [];
  bySourceId = new Map();
  byTitleNorm = new Map();
}

/** 根据 API 的 id 参数（可能含 Fanqie_/原始书名等）定位小说库 .txt 路径；优先书籍 ID 精确，其次书名规范化精确 */
export function resolveNovelFileByClientId_param(originalBookId: string): string | null {
  ensureNovelPathIndex();
  const bookId = parsing.normalizeSourceBookId(originalBookId);
  const targetTitle = parsing.normalizeTitle(originalBookId);
  if (bookId) {
    const fromId = bySourceId.get(bookId);
    if (fromId && fromId.length) return fromId[0].file;
  }
  if (targetTitle) {
    const fromT = byTitleNorm.get(targetTitle);
    if (fromT && fromT.length === 1) return fromT[0].file;
  }
  return null;
}

/**
 * 在扫全量 candidates 前，用索引做 O(1) 命中：按 bookId 或**精确**书名
 */
export function findLocalNovelMatchFromIndex(
  bookName: string,
  bookId?: string,
  platformHint?: string,
): LocalNovelMatch | null {
  ensureNovelPathIndex();
  const targetTitle = parsing.normalizeTitle(bookName);
  const targetId = parsing.normalizeSourceBookId(String(bookId || ''));

  if (targetId) {
    const fromId = bySourceId.get(targetId);
    if (fromId?.length) {
      let pool = fromId;
      const hintLabel = platformHint ? parsing.normalizePlatformLabel(platformHint) : undefined;
      if (hintLabel === '七猫' || hintLabel === '番茄' || hintLabel === '其他' || hintLabel === '本地') {
        const narrowed = pool.filter((c) =>
          hintLabel === '七猫'
            ? c.source === 'QiMao'
            : hintLabel === '番茄'
              ? c.source === 'Fanqie'
              : c.source === 'Local',
        );
        if (narrowed.length) pool = narrowed;
      }
      const e = pool[0];
      return toMatch(e);
    }
  }
  if (targetTitle) {
    const fromT = byTitleNorm.get(targetTitle);
    if (fromT?.length) {
      let pool = fromT;
      const hintLabel = platformHint ? parsing.normalizePlatformLabel(platformHint) : undefined;
      if (hintLabel === '七猫' || hintLabel === '番茄' || hintLabel === '其他' || hintLabel === '本地') {
        const narrowed = pool.filter((c) =>
          hintLabel === '七猫'
            ? c.source === 'QiMao'
            : hintLabel === '番茄'
              ? c.source === 'Fanqie'
              : c.source === 'Local',
        );
        if (narrowed.length) pool = narrowed;
      }
      if (pool.length === 1) return toMatch(pool[0]);
    }
  }
  return null;
}

function toMatch(e: NovelIndexEntry): LocalNovelMatch {
  return {
    seq: e.seq,
    title: e.title,
    file: e.file,
    renderFile: resolvePreferredNovelSourceFile(e.file),
    source: e.source,
    sourceId: e.sourceId,
  };
}

export function listIndexedLocalNovelBooks(): TomatoNovel[] {
  ensureNovelPathIndex();
  return [...indexEntries]
    .map((entry) => {
      const marker = readAiChapterMarker(entry.file);
      const rewriteMeta = readAiRewriteMeta(entry.file);
      return {
        id: `${entry.source}_${entry.sourceId || entry.seq}`,
        sourceBookId: entry.sourceId,
        source: entry.source,
        name: entry.title,
        author: entry.author,
        wordCount: entry.wordCount,
        chapterCount: entry.chapterCount,
        genre: 0,
        creationStatus: 0,
        permissionStatus: 0,
        onShelfTime: entry.onShelfTime,
        latestUpdateTime: entry.latestUpdateTime,
        categoryText: entry.categoryText,
        distributors: [entry.source === 'QiMao' ? '七猫 IAA' : entry.source === 'Local' ? '手动导入' : '本地导入'],
        firstSeen: entry.firstSeen,
        downloadStatus: 'Downloaded' as const,
        file: entry.file,
        aiChapterPreprocessed: Boolean(marker),
        aiChapterAppliedAt: marker?.appliedAt,
        aiRewriteAppliedAt: rewriteMeta?.updatedAt,
        aiRewriteTemplateName: rewriteMeta?.templateName,
      };
    })
    .sort((a, b) => novelBookRecencyMs(b) - novelBookRecencyMs(a));
}

export function findPlatformByNovelSeqIndexed(seq: string, title = '') {
  ensureNovelPathIndex();
  if (!seq && !title) return undefined;
  const targetTitle = parsing.normalizeTitle(title);
  const matches = indexEntries.filter((entry) => !seq || entry.seq === seq);
  const matched = targetTitle
    ? matches.find((entry) => {
        return (
          entry.normTitle === targetTitle ||
          entry.normalizedFilenameTitle === targetTitle ||
          entry.normTitle.includes(targetTitle) ||
          targetTitle.includes(entry.normTitle) ||
          entry.normalizedFilenameTitle.includes(targetTitle) ||
          targetTitle.includes(entry.normalizedFilenameTitle)
        );
      })
    : matches[0];
  return parsing.platformLabelFromSource(matched?.source);
}
