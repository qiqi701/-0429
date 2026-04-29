import fs from 'fs';
import path from 'path';
import { localNovelDir, localNovelRewriteDir } from './config';
import { base64UrlEncode, isWithinDir, writeJsonFileAtomicSync, writeTextFileAtomicSync } from './lib/fsutil';
import { nowText } from './lib/time';

export interface AiRewriteMeta {
  version: 1;
  originalFile: string;
  rewriteFile: string;
  templateId: string;
  templateName: string;
  prompt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PreferredNovelSourcePayload {
  file: string;
  content: string;
  source: 'original' | 'rewrite';
  rewriteMeta: AiRewriteMeta | null;
}

function ensureRewriteDir() {
  fs.mkdirSync(localNovelRewriteDir, { recursive: true });
}

function rewriteKeyForOriginalFile(originalFile: string) {
  const resolved = path.resolve(originalFile);
  if (!isWithinDir(localNovelDir, resolved)) {
    throw new Error(`正文文件不在小说库目录内：${resolved}`);
  }
  const relative = path.relative(localNovelDir, resolved);
  return base64UrlEncode(relative);
}

export function isAiRewriteGeneratedPath(file: string) {
  return isWithinDir(localNovelRewriteDir, path.resolve(file));
}

export function aiRewriteMetaPathForNovelTxt(originalFile: string) {
  ensureRewriteDir();
  return path.join(localNovelRewriteDir, `${rewriteKeyForOriginalFile(originalFile)}.json`);
}

export function aiRewriteTextPathForNovelTxt(originalFile: string) {
  ensureRewriteDir();
  return path.join(localNovelRewriteDir, `${rewriteKeyForOriginalFile(originalFile)}.txt`);
}

export function readAiRewriteMeta(originalFile: string): AiRewriteMeta | null {
  const metaFile = aiRewriteMetaPathForNovelTxt(originalFile);
  if (!fs.existsSync(metaFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaFile, 'utf-8')) as Partial<AiRewriteMeta>;
    if (
      parsed?.version === 1 &&
      typeof parsed.originalFile === 'string' &&
      typeof parsed.rewriteFile === 'string' &&
      typeof parsed.templateId === 'string' &&
      typeof parsed.templateName === 'string' &&
      typeof parsed.prompt === 'string' &&
      typeof parsed.createdAt === 'string' &&
      typeof parsed.updatedAt === 'string'
    ) {
      const rewriteFile = path.resolve(parsed.rewriteFile);
      if (!fs.existsSync(rewriteFile)) return null;
      return {
        version: 1,
        originalFile: path.resolve(parsed.originalFile),
        rewriteFile,
        templateId: parsed.templateId,
        templateName: parsed.templateName,
        prompt: parsed.prompt,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
      };
    }
  } catch {
    /* ignore malformed meta */
  }
  return null;
}

export function readAiRewriteText(originalFile: string): string | null {
  const meta = readAiRewriteMeta(originalFile);
  if (!meta) return null;
  try {
    return fs.readFileSync(meta.rewriteFile, 'utf-8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

export function resolvePreferredNovelSourceFile(
  originalFile: string,
  preferredSource: 'original' | 'rewrite' = 'rewrite',
) {
  if (preferredSource === 'original') {
    return path.resolve(originalFile);
  }
  const meta = readAiRewriteMeta(originalFile);
  return meta?.rewriteFile || path.resolve(originalFile);
}

export function loadPreferredNovelSource(
  originalFile: string,
  preferredSource: 'original' | 'rewrite' = 'rewrite',
): PreferredNovelSourcePayload {
  const rewriteMeta = preferredSource === 'rewrite' ? readAiRewriteMeta(originalFile) : null;
  if (rewriteMeta) {
    return {
      file: rewriteMeta.rewriteFile,
      content: fs.readFileSync(rewriteMeta.rewriteFile, 'utf-8').replace(/^\uFEFF/, ''),
      source: 'rewrite',
      rewriteMeta,
    };
  }
  return {
    file: path.resolve(originalFile),
    content: fs.readFileSync(originalFile, 'utf-8').replace(/^\uFEFF/, ''),
    source: 'original',
    rewriteMeta: null,
  };
}

export function writeAiRewriteForNovelTxt(
  originalFile: string,
  payload: {
    content: string;
    templateId: string;
    templateName: string;
    prompt: string;
    preserveCreatedAt?: string;
  },
): AiRewriteMeta {
  const resolvedOriginal = path.resolve(originalFile);
  const rewriteFile = aiRewriteTextPathForNovelTxt(resolvedOriginal);
  const metaFile = aiRewriteMetaPathForNovelTxt(resolvedOriginal);
  const now = nowText();
  const meta: AiRewriteMeta = {
    version: 1,
    originalFile: resolvedOriginal,
    rewriteFile,
    templateId: String(payload.templateId || '').trim() || 'manual',
    templateName: String(payload.templateName || '').trim() || '手动编辑',
    prompt: String(payload.prompt || '').trim(),
    createdAt: String(payload.preserveCreatedAt || now),
    updatedAt: now,
  };
  writeTextFileAtomicSync(rewriteFile, String(payload.content || '').replace(/^\uFEFF/, ''));
  writeJsonFileAtomicSync(metaFile, meta);
  return meta;
}
