import fs from 'fs';
import path from 'path';
import { backgroundLibraryDir, bgmLibraryDir, paths } from './config';
import { fileExists, writeJsonFileAtomicSync } from './lib/fsutil';

export const DEFAULT_STORY_MATERIAL_CATEGORIES: string[] = [
  '现代言情',
  '古代言情',
  '都市现代',
  '家庭斗争',
  '穿越系统',
];

const FILE_NAME = 'story-material-categories.json';

let cacheCategories: string[] | null = null;

function categoriesFilePath(): string {
  fs.mkdirSync(paths.localStateDir, { recursive: true });
  return path.join(paths.localStateDir, FILE_NAME);
}

export function loadStoryCategories(): string[] {
  if (cacheCategories) return cacheCategories;
  const fp = categoriesFilePath();
  if (!fileExists(fp)) {
    cacheCategories = [...DEFAULT_STORY_MATERIAL_CATEGORIES];
    return cacheCategories;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf-8'));
    const arr = Array.isArray(parsed?.categories)
      ? (parsed.categories as unknown[])
          .map((x) => String(x || '').trim())
          .filter((x) => x.length > 0)
      : null;
    if (arr && arr.length > 0) {
      const seen = new Set<string>();
      const dedup = arr.filter((x) => (seen.has(x) ? false : (seen.add(x), true)));
      cacheCategories = dedup;
      return cacheCategories;
    }
  } catch {
    /* fall through default */
  }
  cacheCategories = [...DEFAULT_STORY_MATERIAL_CATEGORIES];
  return cacheCategories;
}

export function invalidateStoryCategoryCache(): void {
  cacheCategories = null;
}

function sanitizeStoryCategoryLabel(raw: unknown): string {
  const v = String(raw || '').trim().slice(0, 48);
  if (!v.length) throw new Error('分类名称不能为空。');
  if (/[/\\.]/.test(v)) throw new Error('分类名称不能包含路径分隔符或句点。');
  return v;
}

/** 当前允许的背景/BGM 题材文件夹名集合（服务端校验） */
export function allowedStoryCategoriesSet(): Set<string> {
  return new Set(loadStoryCategories());
}

function categoryDirHasEntries(dirPath: string): boolean {
  if (!fileExists(dirPath)) return false;
  try {
    return fs.readdirSync(dirPath).length > 0;
  } catch {
    return true;
  }
}

/**
 * 从列表移除某些分类名时，对应「素材库/背景图片/<名>」「素材库/背景音乐/<名>」须为空目录或可不存在。
 */
export function assertCategoriesSafeToRemove(removed: string[]): void {
  for (const name of removed) {
    const trimmed = String(name || '').trim();
    if (!trimmed) continue;
    const bg = path.join(backgroundLibraryDir, trimmed);
    const gm = path.join(bgmLibraryDir, trimmed);
    if (categoryDirHasEntries(bg)) {
      throw new Error(
        `无法移除分类「${trimmed}」：背景图片库该文件夹下仍有文件，请先移走或改分类素材后再删除。`,
      );
    }
    if (categoryDirHasEntries(gm)) {
      throw new Error(
        `无法移除分类「${trimmed}」：背景音乐库该文件夹下仍有文件，请先移走或改分类素材后再删除。`,
      );
    }
  }
}

export type StoryCategoriesPayload = {
  categories: string[];
};

export function replaceStoryCategories(payload: StoryCategoriesPayload): string[] {
  const raw = payload?.categories;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('至少需要保留一个全局题材分类。');
  }
  const next: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const label = sanitizeStoryCategoryLabel(item);
    if (seen.has(label)) continue;
    seen.add(label);
    next.push(label);
  }
  if (next.length === 0) throw new Error('有效分类列表不能为空。');

  const prevSet = new Set(loadStoryCategories());
  const removed = [...prevSet].filter((x) => !next.includes(x));
  assertCategoriesSafeToRemove(removed);

  const fp = categoriesFilePath();
  fs.mkdirSync(paths.localStateDir, { recursive: true });
  writeJsonFileAtomicSync(fp, { categories: next });
  invalidateStoryCategoryCache();
  return next;
}
