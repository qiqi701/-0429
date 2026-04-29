import fs from 'fs';
import path from 'path';
import { localNovelDir } from './config';
import { walkFiles } from './lib/fsutil';
import { runAiNovelChapterOnText } from './aiNovelChapterRun';
import {
  assessAiChapterOutputQuality,
  buildAiChapterQualityErrorMessage,
  prepareNovelTextForAiChapter,
} from './aiNovelChapterQuality';
import { buildAndWriteAiChaptersSidecar } from './novelChapterPreprocess';
import { invalidateNovelPathIndex } from './novelPathIndex';
import { writeAiChapterMarker } from './aiChapterMarker';

export type BatchChapterItem = {
  file: string;
  ok: boolean;
  charCount?: number;
  error?: string;
};

/**
 * 与 ensureAllLibraryNovelSidecars 相同的 .txt 扫描范围：小说库下全部 .txt，排除备份子目录。
 */
export function listLibraryNovelTxtFiles(): string[] {
  const files = walkFiles(localNovelDir, new Set(['.txt'])).filter(
    (f) => !f.includes(`${path.sep}_qimao_full_batch_bak${path.sep}`),
  );
  return files.sort();
}

/**
 * 按顺序对小说库中的若干本做 AI 切章并生成章节 sidecar。
 * 大库请配合 limit，避免一次性排队数千次 API 调用（费用与耗时会极高）。
 */
export async function batchAiChapterSplitLibrary(options: {
  limit?: number;
  startIndex?: number;
  delayMs?: number;
  onProgress?: (item: BatchChapterItem, index: number, total: number) => void;
}): Promise<{ items: BatchChapterItem[]; ok: number; failed: number; totalPicked: number }> {
  const all = listLibraryNovelTxtFiles();
  const start = Math.max(0, Math.floor(options.startIndex ?? 0));
  const lim = options.limit != null && Number.isFinite(options.limit) && (options.limit as number) > 0
    ? Math.floor(options.limit as number)
    : all.length - start;
  const slice = all.slice(start, start + lim);
  const delay = Math.max(0, options.delayMs ?? 1500);
  const items: BatchChapterItem[] = [];
  let ok = 0;
  let failed = 0;
  const total = slice.length;

  for (let i = 0; i < slice.length; i++) {
    const file = slice[i]!;
    let item: BatchChapterItem;
    try {
      const raw = fs.readFileSync(file, 'utf-8');
      if (!raw.trim()) {
        item = { file, ok: false, error: '空文件' };
        failed++;
        items.push(item);
        options.onProgress?.(item, i, total);
        if (delay && i < slice.length - 1) await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      const prepared = prepareNovelTextForAiChapter(raw);
      if (!prepared.text.trim()) {
        item = { file, ok: false, error: '净化后无可切章正文' };
        failed++;
        items.push(item);
        options.onProgress?.(item, i, total);
        if (delay && i < slice.length - 1) await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      const r = runAiNovelChapterOnText(prepared.text);
      if (r.ok === false) {
        item = { file, ok: false, error: r.error };
        failed++;
        items.push(item);
        options.onProgress?.(item, i, total);
        if (delay && i < slice.length - 1) await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      const quality = assessAiChapterOutputQuality(prepared.text, r.text, prepared.plainTextLength);
      if (!quality.ok) {
        item = { file, ok: false, error: buildAiChapterQualityErrorMessage(quality) };
        failed++;
        items.push(item);
        options.onProgress?.(item, i, total);
        if (delay && i < slice.length - 1) await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      buildAndWriteAiChaptersSidecar(file, r.text.replace(/^\uFEFF/, ''));
      try {
        writeAiChapterMarker(file);
      } catch {
        /* ignore */
      }
      item = {
        file,
        ok: true,
        charCount: r.text.length,
      };
      ok++;
      items.push(item);
    } catch (e) {
      item = { file, ok: false, error: e instanceof Error ? e.message : String(e) };
      failed++;
      items.push(item);
    }
    options.onProgress?.(items[items.length - 1]!, i, total);
    if (delay && i < slice.length - 1) {
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  try {
    invalidateNovelPathIndex();
  } catch {
    /* ignore */
  }
  return { items, ok, failed, totalPicked: total };
}
