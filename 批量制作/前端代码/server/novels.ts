import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { tomatoCacheFile, localNovelDir, qimaoOutputDir, processedDir, outputDir } from './config';
import { walkFiles, fileExists, writeTextFileAtomicSync } from './lib/fsutil';
import { localDateText, localDateTimeText, novelBookRecencyMs } from './lib/time';
import {
  findLocalNovelMatchFromIndex,
  invalidateNovelPathIndex,
  listIndexedLocalNovelBooks,
  findPlatformByNovelSeqIndexed,
} from './novelPathIndex';
import type { LocalNovelMatch } from './types';
import { ensureNovelChaptersSidecar } from './novelChapterPreprocess';
import { readAiChapterMarker } from './aiChapterMarker';
import { readAiRewriteMeta, resolvePreferredNovelSourceFile } from './aiRewriteStorage';
import { scheduleAutoAiChapterAfterImport } from './autoAiChapterOnImport';
import { novelBackendHtmlToDisplayPlain } from '../src/utils/novelChapters';
import {
  firstMatch,
  extractNovelSourceId,
  extractNovelImportedAt,
  extractNovelOnShelfTime,
  extractDateOnly,
  deriveShelfDateFromFilename,
  extractNovelCategory,
  extractNovelWordCount,
  inferNovelSource,
  parseNovelFilenameInfo,
  normalizeSourceBookId,
  normalizeTitle,
  safeNovelFilename,
  platformLabelFromSource,
  normalizePlatformLabel,
} from './parsing';

const MANUAL_IMPORT_SOURCE_LABEL = '其他平台/手动粘贴';
const MANUAL_IMPORT_FILENAME_TAG = '其他平台导入';

export function mapTomatoBook(raw: any) {
  if (raw == null || typeof raw !== 'object') {
    return null;
  }
  const bookId = String(raw.book_id ?? raw.id ?? '');
  return {
    id: bookId,
    source: 'Fanqie',
    name: String(raw.book_name ?? raw.name ?? ''),
    author: String(raw.author ?? ''),
    wordCount: Number(raw.word_count ?? 0),
    chapterCount: Number(raw.chapter_amount ?? raw.chapterCount ?? 0),
    genre: Number(raw.genre ?? 0),
    creationStatus: Number(raw.creation_status ?? 0),
    permissionStatus: Number(raw.permission_status ?? 0),
    onShelfTime: String(raw.on_shelf_time ?? ''),
    latestUpdateTime: String(raw.latest_update_time ?? ''),
    categoryText: String(raw.category_text ?? ''),
    distributors: Array.isArray(raw.distributors) ? raw.distributors : [],
    firstSeen: raw.first_seen,
    downloadStatus: 'None',
  };
}

export function loadTomatoBooksFromCache() {
  if (!fileExists(tomatoCacheFile)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(tomatoCacheFile, 'utf-8')) as unknown;
    const list = Array.isArray(raw) ? raw : Object.values((raw as Record<string, unknown>) || {});
    return list
      .map((item) => mapTomatoBook(item))
      .filter((book): book is NonNullable<typeof book> => book != null);
  } catch (error) {
    console.error('[tomato/books] 读取 all_books_cache.json 失败', error);
    return [];
  }
}

function resolveLocalNovelTimes(content: string, filename: string, source: 'Fanqie' | 'QiMao' | 'Local', stat: fs.Stats) {
  const statTime = localDateTimeText(stat.birthtimeMs ? stat.birthtime : stat.mtime);
  const importedAt = extractNovelImportedAt(content, statTime);
  const filenameShelfDate = deriveShelfDateFromFilename(filename, importedAt, '');
  const importedDate = extractDateOnly(importedAt, localDateText(stat.birthtimeMs ? stat.birthtime : stat.mtime));
  const onShelfTime = extractDateOnly(
    extractNovelOnShelfTime(content, ''),
    source === 'QiMao' ? (filenameShelfDate || importedDate) : (filenameShelfDate || importedDate),
  );
  const firstSeen = importedAt;
  const latestUpdateTime = importedAt;

  return {
    onShelfTime,
    firstSeen,
    latestUpdateTime,
  };
}

export function findLocalNovelMatch(
  bookName: string,
  bookId?: string,
  platformHint?: string,
  options?: { preferredSource?: 'original' | 'rewrite' },
): LocalNovelMatch | null {
  const fromIndex = findLocalNovelMatchFromIndex(bookName, bookId, platformHint);
  if (fromIndex) return fromIndex;

  const files = walkFiles(localNovelDir, new Set(['.txt'])).filter(
    (file) => !file.includes(`${path.sep}_qimao_full_batch_bak${path.sep}`),
  );
  const targetTitle = normalizeTitle(bookName);
  const targetId = normalizeSourceBookId(String(bookId || ''));

  const candidates = files
    .map((file) => {
      const filenameInfo = parseNovelFilenameInfo(file);
      if (!filenameInfo) return null;
      let content = '';
      try {
        content = fs.readFileSync(file, 'utf-8');
      } catch {
        return null;
      }
      const title = firstMatch(content, /^《(.+?)》/m, filenameInfo.title);
      const sourceId = extractNovelSourceId(content, '');
      const source = inferNovelSource(content, path.basename(file));
      return {
        seq: filenameInfo.seq,
        title,
        file,
        source,
        sourceId,
        normalizedTitle: normalizeTitle(title),
        normalizedFilenameTitle: normalizeTitle(filenameInfo.title),
      };
    })
    .filter((candidate): candidate is LocalNovelMatch & {
      sourceId: string;
      normalizedTitle: string;
      normalizedFilenameTitle: string;
    } => Boolean(candidate));

  const hintLabel = platformHint ? normalizePlatformLabel(platformHint) : undefined;
  let pool = candidates;
  if (hintLabel === '七猫' || hintLabel === '番茄') {
    const narrowed = candidates.filter((c) =>
      hintLabel === '七猫'
        ? c.source === 'QiMao'
        : hintLabel === '番茄'
          ? c.source === 'Fanqie'
          : c.source === 'Local',
    );
    if (narrowed.length) pool = narrowed;
  }

  const byId = targetId
    ? pool.find((candidate) => candidate.sourceId === targetId)
    : undefined;
  if (byId) {
      return {
        seq: byId.seq,
        title: byId.title,
        file: byId.file,
        renderFile: resolvePreferredNovelSourceFile(byId.file, options?.preferredSource || 'rewrite'),
        source: byId.source,
        sourceId: byId.sourceId,
      };
  }

  const byTitle = targetTitle
    ? pool.find((candidate) =>
        candidate.normalizedTitle === targetTitle ||
        candidate.normalizedFilenameTitle === targetTitle ||
        candidate.normalizedTitle.includes(targetTitle) ||
        targetTitle.includes(candidate.normalizedTitle),
      )
    : undefined;

  return byTitle
    ? {
        seq: byTitle.seq,
        title: byTitle.title,
        file: byTitle.file,
        renderFile: resolvePreferredNovelSourceFile(byTitle.file, options?.preferredSource || 'rewrite'),
        source: byTitle.source,
        sourceId: byTitle.sourceId,
      }
    : null;
}

function parseLocalNovelFile(filepath: string) {
  const content = fs.readFileSync(filepath, 'utf-8');
  const stat = fs.statSync(filepath);
  const filename = path.basename(filepath, path.extname(filepath));
  const fallbackTitle = filename
    .replace(/^\d+_/, '')
    .replace(/_七猫新书_\d{4}-\d{2}-\d{2}$/, '')
    .replace(/_13k 以上新书_\d+$/, '')
    .replace(/_今日新书_\d+$/, '')
    .replace(/_手动选择_\d+$/, '');
  const title = firstMatch(content, /^《(.+?)》/m, fallbackTitle);
  const author = firstMatch(content, /^作者[:：]\s*(.+)$/m, '未知作者');
  const bookId = extractNovelSourceId(content, filename);
  const chapterCount = (content.match(/^第\s*\d+\s*章/gm) || []).length;
  const bodyStart = content.indexOf('第1章');
  const body = bodyStart >= 0 ? content.slice(bodyStart) : content;
  const wordCount = extractNovelWordCount(content, Array.from(body.replace(/\s/g, '')).length);
  const source = inferNovelSource(content, filename);
  const { onShelfTime, firstSeen, latestUpdateTime } = resolveLocalNovelTimes(content, filename, source, stat);
  const categoryText = extractNovelCategory(
    content,
    source === 'QiMao'
      ? '七猫中文/本地导入'
      : source === 'Local'
        ? '其他平台/手动导入'
        : '番茄小说/本地导入',
  );
  const sourceLine = firstMatch(content, /^源[:：]\s*(.+)$/m, '');
  const distributor = sourceLine
    ? sourceLine.split('|')[0].trim()
    : source === 'QiMao'
      ? '七猫 IAA'
      : source === 'Local'
        ? '手动导入'
      : '本地导入';

  return {
    id: `${source}_${bookId}`,
    sourceBookId: bookId,
    source,
    name: title,
    author,
    wordCount,
    chapterCount,
    genre: 0,
    creationStatus: 0,
    permissionStatus: 0,
    onShelfTime,
    latestUpdateTime,
    categoryText,
    distributors: [distributor].filter(Boolean),
    firstSeen,
    downloadStatus: 'Downloaded',
    file: filepath,
  };
}

export function listLocalNovelBooks() {
  const books = listIndexedLocalNovelBooks();
  const processedSeqs = new Set<string>();
  const videoSeqs = new Set<string>();

  walkFiles(processedDir, new Set(['.txt']))
    .filter((file) => !file.includes(`${path.sep}不合格${path.sep}`))
    .forEach((file) => {
      const seq = path.basename(file).match(/^(\d+)_/)?.[1];
      if (seq) processedSeqs.add(seq.padStart(3, '0'));
    });

  walkFiles(outputDir, new Set(['.mp4']))
    .filter((file) => !/\.(?:render|pause|final)\.mp4$/i.test(path.basename(file)))
    .forEach((file) => {
      const parsed = parseVideoFilenameInfo(file);
      if (parsed?.seq) videoSeqs.add(String(parsed.seq).padStart(3, '0'));
    });

  return books.map((book: any) => {
    const seq = String(book.seq || path.basename(String(book.file || '')).match(/^(\d+)_/)?.[1] || '').padStart(3, '0');
    let currentStatus: '已入库' | '已预处理' | '已生成视频' = '已入库';
    if (seq && processedSeqs.has(seq)) currentStatus = '已预处理';
    if (seq && videoSeqs.has(seq)) currentStatus = '已生成视频';
    return {
      ...book,
      seq,
      currentStatus,
    };
  });
}

function buildDownloadedKeySet() {
  const keys = new Set<string>();
  listLocalNovelBooks().forEach((book: any) => {
    const sourceBookId = String(book.sourceBookId || '').trim();
    if (sourceBookId) {
      keys.add(`${book.source}:${normalizeSourceBookId(sourceBookId)}`);
    }
    keys.add(`${book.source}:title:${normalizeTitle(book.name)}`);
  });
  return keys;
}

function withDownloadStatus(book: any, downloadedKeys = buildDownloadedKeySet()) {
  const sourceBookId = normalizeSourceBookId(String(book.sourceBookId || book.id || ''));
  const isDownloaded =
    downloadedKeys.has(`${book.source}:${sourceBookId}`) ||
    downloadedKeys.has(`${book.source}:title:${normalizeTitle(book.name || '')}`);
  const base: any = {
    ...book,
    sourceBookId,
    downloadStatus: isDownloaded ? 'Downloaded' : 'None',
  };
  if (!isDownloaded) {
    return base;
  }
  const hint = platformLabelFromSource(book.source);
  const idHint = String(book.sourceBookId || book.id || '')
    .replace(/^Fanqie_/i, '')
    .replace(/^QiMao_/i, '');
  const match = findLocalNovelMatch(
    String(book.name || ''),
    idHint || String(book.id || ''),
    hint,
  );
  if (match?.file) {
    const marker = readAiChapterMarker(match.file);
    const rewriteMeta = readAiRewriteMeta(match.file);
    if (marker) {
      return {
        ...base,
        aiChapterPreprocessed: true,
        aiChapterAppliedAt: marker.appliedAt,
        aiRewriteAppliedAt: rewriteMeta?.updatedAt,
        aiRewriteTemplateName: rewriteMeta?.templateName,
      };
    }
    if (rewriteMeta) {
      return {
        ...base,
        aiChapterPreprocessed: false,
        aiRewriteAppliedAt: rewriteMeta.updatedAt,
        aiRewriteTemplateName: rewriteMeta.templateName,
      };
    }
  }
  return { ...base, aiChapterPreprocessed: false };
}

function findLatestQimaoMetaFile(targetDate?: string) {
  const files = walkFiles(qimaoOutputDir, new Set(['.json'])).filter((file) =>
    /^qimao_today_meta_\d{4}-\d{2}-\d{2}\.json$/.test(path.basename(file)),
  );
  if (targetDate) {
    const exact = files
      .filter((file) => path.basename(file) === `qimao_today_meta_${targetDate}.json`)
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (exact) return exact;
  }
  return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

function loadQimaoMonitorBooks(targetDate?: string) {
  const metaFile = findLatestQimaoMetaFile(targetDate);
  if (!metaFile) return [];
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8')) as any;
    const metaDate = String(meta.targetDate || '').slice(0, 10);
    if (targetDate && metaDate && metaDate !== targetDate) return [];
    const items = Array.isArray(meta.items) ? meta.items : [];
    return items.map((item: any) => {
      const sourceBookId = String(item.sourceBookId || item.bookId || item.id || '');
      const onShelfTime = String(item.onShelfTime || item.shelfDate || metaDate || '');
      return {
        id: `QiMao_${sourceBookId}`,
        sourceBookId,
        source: 'QiMao',
        name: String(item.title || item.name || ''),
        author: String(item.author || ''),
        wordCount: Number(item.wordCount || item.word_count || 0),
        chapterCount: Number(item.chapterCount || item.chapter_count || 0),
        genre: 0,
        creationStatus: 0,
        permissionStatus: 0,
        onShelfTime,
        latestUpdateTime: String(item.latestUpdateTime || onShelfTime),
        categoryText: String(item.categoryText || item.category_text || '七猫中文/今日新书'),
        distributors: ['七猫 IAA'],
        firstSeen: onShelfTime,
        dateKeyUsed: item.dateKeyUsed,
        downloadStatus: 'None',
      };
    });
  } catch (error) {
    console.error('[qimao/books] 读取七猫今日元数据失败', error);
    return [];
  }
}

export function listMonitorBooks(filters: {
  source?: string;
  date?: string;
  minWordCount?: number;
  maxWordCount?: number;
}) {
  const source = filters.source || 'All';
  const targetDate = filters.date || localDateText();
  const downloadedKeys = buildDownloadedKeySet();
  const tomatoBooks = loadTomatoBooksFromCache().filter(
    (book: any) => !targetDate || String(book.onShelfTime || '').startsWith(targetDate),
  );
  const qimaoBooks = loadQimaoMonitorBooks(targetDate);
  return [...tomatoBooks, ...qimaoBooks]
    .map((book) => withDownloadStatus(book, downloadedKeys))
    .filter((book: any) => {
      if (source !== 'All' && book.source !== source) return false;
      if (filters.minWordCount && book.wordCount < filters.minWordCount) return false;
      if (filters.maxWordCount && book.wordCount > filters.maxWordCount) return false;
      return true;
    })
    .sort((a: any, b: any) => novelBookRecencyMs(b) - novelBookRecencyMs(a));
}

export function nextNovelSeq() {
  const seqs = walkFiles(localNovelDir, new Set(['.txt']))
    .map((file) => path.basename(file).match(/^(\d+)_/)?.[1])
    .filter((value): value is string => Boolean(value))
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value));
  return Math.max(0, ...seqs) + 1;
}

function findQimaoDownloadedFile(bookId: string) {
  const targetId = normalizeSourceBookId(bookId);
  const files = walkFiles(qimaoOutputDir, new Set(['.txt']));
  return files.find((file) => path.basename(file).startsWith(`qimao_${targetId}_`));
}

export function copyQimaoBookToLibrary(book: any, seq: number) {
  const sourceBookId = normalizeSourceBookId(String(book.bookId || book.id || book.sourceBookId || ''));
  const sourceFile = findQimaoDownloadedFile(sourceBookId);
  if (!sourceFile) {
    throw new Error(`未找到七猫 ${sourceBookId} 的暂存正文，请先扫描七猫。`);
  }
  const content = fs.readFileSync(sourceFile, 'utf-8');
  const title = firstMatch(content, /^《(.+?)》/m, String(book.bookName || book.name || sourceBookId));
  const onShelfTime =
    extractNovelOnShelfTime(content, '') ||
    String(book.onShelfTime || book.shelfDate || localDateText()).slice(0, 10);
  let normalizedContent = content;
  if (!/^上架时间[:：]/im.test(normalizedContent)) {
    normalizedContent = normalizedContent.replace(
      /^(书籍\s*ID|BookID)[:：].*$/im,
      (line) => `上架时间：${onShelfTime}\n${line}`,
    );
  }
  const filename = `${String(seq).padStart(3, '0')}_${safeNovelFilename(title)}_七猫新书_${onShelfTime}.txt`;
  const targetFile = path.join(localNovelDir, filename);
  fs.mkdirSync(localNovelDir, { recursive: true });
  fs.writeFileSync(targetFile, normalizedContent, 'utf-8');
  invalidateNovelPathIndex();
  try {
    ensureNovelChaptersSidecar(targetFile, { force: true });
  } catch {
    /* 侧车失败不阻止入库 */
  }
  scheduleAutoAiChapterAfterImport(targetFile, '七猫存库');
  return targetFile;
}

function isManualImportedNovel(content: string, filename: string) {
  return /^源[:：]\s*其他平台\/手动粘贴/im.test(content) || filename.includes(`_${MANUAL_IMPORT_FILENAME_TAG}_`);
}

function resolveExistingManualNovelFile(
  title: string,
  sourceBookId: string,
  options?: { allowExactTitleMatch?: boolean },
) {
  const targetTitle = normalizeTitle(title);
  const targetId = normalizeSourceBookId(sourceBookId);
  const files = walkFiles(localNovelDir, new Set(['.txt'])).filter(
    (file) => !file.includes(`${path.sep}_qimao_full_batch_bak${path.sep}`),
  );

  for (const file of files) {
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf-8');
    } catch {
      continue;
    }
    const filename = path.basename(file);
    if (!isManualImportedNovel(content, filename)) continue;

    const existingId = normalizeSourceBookId(extractNovelSourceId(content, ''));
    if (targetId && existingId === targetId) {
      return file;
    }

    const existingTitle = normalizeTitle(firstMatch(content, /^《(.+?)》/m, ''));
    if (
      options?.allowExactTitleMatch &&
      targetTitle &&
      existingTitle &&
      existingTitle === targetTitle
    ) {
      return file;
    }
  }

  return null;
}

export function upsertManualNovelToLibrary(options: {
  bookName?: string;
  bookId?: string;
  rawContent: string;
}) {
  const rawBody = String(options.rawContent || '').replace(/^\uFEFF/, '').trim();
  const plainBody = novelBackendHtmlToDisplayPlain(rawBody);
  if (!plainBody.trim()) {
    throw new Error('右侧小说框里没有可保存的正文，请先粘贴小说内容。');
  }

  const explicitBookId = normalizeSourceBookId(String(options.bookId || ''));
  const bodyHash = crypto.createHash('sha1').update(plainBody).digest('hex').slice(0, 8);
  const generatedManualId = `manual_${Date.now()}_${bodyHash}`;
  const title = String(options.bookName || options.bookId || `手动粘贴_${localDateTimeText(new Date()).replace(/[-:\s]/g, '')}_${bodyHash}`).trim();
  const normalizedBookId =
    explicitBookId ||
    generatedManualId;
  const today = localDateText();
  const existingFile = resolveExistingManualNovelFile(title, normalizedBookId, {
    allowExactTitleMatch: false,
  });
  const targetFile =
    existingFile ||
    path.join(
      localNovelDir,
      `${String(nextNovelSeq()).padStart(3, '0')}_${safeNovelFilename(title)}_${MANUAL_IMPORT_FILENAME_TAG}_${today}.txt`,
    );

  const normalizedContent = [
    `《${title}》`,
    `书籍ID：${normalizedBookId}`,
    '作者：未知作者',
    '分类：其他',
    `源：${MANUAL_IMPORT_SOURCE_LABEL}`,
    `上架时间：${today}`,
    `导出时间：${localDateTimeText(new Date())}`,
    '',
    plainBody,
  ].join('\n');

  fs.mkdirSync(localNovelDir, { recursive: true });
  writeTextFileAtomicSync(targetFile, normalizedContent);
  invalidateNovelPathIndex();
  try {
    ensureNovelChaptersSidecar(targetFile, { force: true });
  } catch {
    /* 侧车失败不阻止手动入库 */
  }
  scheduleAutoAiChapterAfterImport(targetFile, '其他平台粘贴存库');

  const seq = path.basename(targetFile).match(/^(\d+)_/)?.[1]?.padStart(3, '0') || '000';
  return {
    seq,
    title,
    file: targetFile,
    source: 'Local' as const,
    sourceId: normalizedBookId,
  };
}

export function parseVideoFilenameInfo(file: string) {
  const basename = path.basename(file);
  if (/\.(?:render|pause|final)\.mp4$/i.test(basename)) return null;
  const stem = basename.replace(/\.mp4$/i, '');
  const match = stem.match(/^(\d+)_(.+?)_(\d+)_(\d{4}-\d{2}-\d{2})$/);
  if (!match) {
    return {
      title: stem,
      chapter: '',
      seq: '',
    };
  }
  return {
    seq: match[1].padStart(3, '0'),
    title: match[2],
    chapter: match[3],
  };
}

export function findPlatformByNovelSeq(seq: string, title = '') {
  return findPlatformByNovelSeqIndexed(seq, title);
}

/**
 * 索引未覆盖时的后备：小范围扫描（仅作兼容；新逻辑以 novelPathIndex 为准）
 */
export function findNovelContentFileLegacyScan(originalBookId: string): string | null {
  const bookId = normalizeSourceBookId(originalBookId);
  const targetTitle = normalizeTitle(originalBookId);
  const files = walkFiles(localNovelDir, new Set(['.txt'])).filter(
    (file) => !file.includes(`${path.sep}_qimao_full_batch_bak${path.sep}`),
  );
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8');
    const sourceId = extractNovelSourceId(content, '');
    if (sourceId === bookId || file.includes(bookId) || file.includes(originalBookId)) {
      return file;
    }
    const titleMatch = content.match(/^《(.+?)》/m);
    if (
      targetTitle &&
      titleMatch &&
      (normalizeTitle(titleMatch[1]).includes(targetTitle) || targetTitle.includes(normalizeTitle(titleMatch[1])))
    ) {
      return file;
    }
  }
  return null;
}

export { normalizeSourceBookId, normalizeTitle, normalizePlatformLabel, platformLabelFromSource, firstMatch, extractNovelSourceId };
