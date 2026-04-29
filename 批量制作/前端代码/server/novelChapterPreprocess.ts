/**
 * 小说章节侧车（.chapters.v1.json）。切分与章号与 `src/utils/novelChapters.ts` 完全一致：
 * 第N章、第1章 整本、独立行 01/02/「分章10」等，见 `novelChapters.ts` 顶部说明（无全文字数门槛）。
 */
import fs from 'fs';
import path from 'path';
import { nowText } from './lib/time';
import { preprocessNovelRawForStorage } from '../src/utils/novelChapters';
import { fileExists, walkFiles, writeJsonFileAtomicSync } from './lib/fsutil';
import { localNovelDir } from './config';

export const NOVEL_CHAPTERS_SIDECAR_SUFFIX = '.chapters.v1.json';

export type NovelChaptersSidecarV1 = {
  version: 1;
  sourceFile: string;
  sourceMtimeMs: number;
  sourceSize: number;
  plainTextLength: number;
  sectionCount: number;
  /** 与制作页可勾选列表同源 */
  chapterNos: number[];
  generatedAt: string;
  generatedBy?: 'rule' | 'ai';
  sections: Array<{
    index: number;
    title: string;
    chapterNo: number | null;
    body: string;
    charCount: number;
  }>;
};

export function sidecarPathForNovelTxt(novelFilePath: string): string {
  return novelFilePath + NOVEL_CHAPTERS_SIDECAR_SUFFIX;
}

function readJsonSidecar(p: string): NovelChaptersSidecarV1 | null {
  try {
    if (!fileExists(p)) {
      return null;
    }
    const raw = fs.readFileSync(p, 'utf-8');
    const o = JSON.parse(raw) as NovelChaptersSidecarV1;
    if (o && o.version === 1 && Array.isArray(o.sections) && Array.isArray(o.chapterNos)) return o;
  } catch {
    /* ignore */
  }
  return null;
}

function writeChaptersSidecarFromRaw(
  novelFilePath: string,
  raw: string,
  stat: fs.Stats,
  options?: { generatedBy?: 'rule' | 'ai' },
): NovelChaptersSidecarV1 {
  const { plainTextLength, sections, chapterNos } = preprocessNovelRawForStorage(raw);
  const sidecar: NovelChaptersSidecarV1 = {
    version: 1,
    sourceFile: path.basename(novelFilePath),
    sourceMtimeMs: stat.mtimeMs,
    sourceSize: stat.size,
    plainTextLength,
    sectionCount: sections.length,
    chapterNos,
    generatedAt: nowText(),
    generatedBy: options?.generatedBy ?? 'rule',
    sections,
  };
  const out = sidecarPathForNovelTxt(novelFilePath);
  writeJsonFileAtomicSync(out, sidecar);
  return sidecar;
}

export function buildAndWriteChaptersSidecar(
  novelFilePath: string,
  raw: string,
  stat: fs.Stats,
): NovelChaptersSidecarV1 {
  return writeChaptersSidecarFromRaw(novelFilePath, raw, stat, { generatedBy: 'rule' });
}

export function buildAndWriteAiChaptersSidecar(
  novelFilePath: string,
  aiChapterText: string,
): NovelChaptersSidecarV1 {
  const abs = path.resolve(novelFilePath);
  if (!fileExists(abs)) {
    throw new Error(`未找到文件：${abs}`);
  }
  const stat = fs.statSync(abs);
  return writeChaptersSidecarFromRaw(abs, aiChapterText, stat, { generatedBy: 'ai' });
}

/**
 * 若 .txt 比侧车新，或侧车损坏，或 force，则重算并写入侧车文件。
 * @returns 侧车；失败时 throw
 */
export function ensureNovelChaptersSidecar(novelFilePath: string, options?: { force?: boolean }): NovelChaptersSidecarV1 {
  const abs = path.resolve(novelFilePath);
  if (!fileExists(abs)) {
    throw new Error(`未找到文件：${abs}`);
  }
  const stat = fs.statSync(abs);
  const sidePath = sidecarPathForNovelTxt(abs);
  if (!options?.force) {
    const existing = readJsonSidecar(sidePath);
    if (existing && existing.sourceMtimeMs === stat.mtimeMs && existing.sourceSize === stat.size) {
      return existing;
    }
  }
  const content = fs.readFileSync(abs, 'utf-8');
  return buildAndWriteChaptersSidecar(abs, content, stat);
}

/**
 * 扫描小说库内全部 .txt，为每本生成/更新侧车。
 */
export function ensureAllLibraryNovelSidecars(options?: { force?: boolean; limit?: number }): {
  ok: number;
  failed: number;
  errors: string[];
} {
  const files = walkFiles(localNovelDir, new Set(['.txt'])).filter(
    (f) => !f.includes(`${path.sep}_qimao_full_batch_bak${path.sep}`),
  );
  const limit = options?.limit && options.limit > 0 ? options.limit : files.length;
  let ok = 0;
  let failed = 0;
  const errors: string[] = [];
  for (let i = 0; i < Math.min(files.length, limit); i++) {
    const f = files[i];
    try {
      ensureNovelChaptersSidecar(f, { force: options?.force });
      ok += 1;
    } catch (e) {
      failed += 1;
      errors.push(`${f}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { ok, failed, errors };
}
