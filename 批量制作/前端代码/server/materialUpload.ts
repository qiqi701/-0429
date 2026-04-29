import path from 'path';
import fs from 'fs';
import type { Request, Response } from 'express';
import {
  materialRoot,
  backgroundLibraryDir,
  bgmLibraryDir,
  endFrameLibraryDir,
  topLayerLibraryDir,
} from './config';
import { base64UrlDecode, isWithinDir, safeRelative } from './lib/fsutil';
import { invalidateMaterialIndex, upsertIndexedMaterialEntry } from './materialIndex';
import { imageMaterialExts, audioMaterialExts, endFrameVideoExts } from './materials';
import type { StoredUserAccount } from './auth';
import { allowedStoryCategoriesSet } from './storyMaterialCategories';

const TYPE_TO_DIR = {
  Background: backgroundLibraryDir,
  BGM: bgmLibraryDir,
  EndFrame: endFrameLibraryDir,
  TopLayer: topLayerLibraryDir,
} as const;

const TYPE_TO_EXTS = {
  Background: imageMaterialExts,
  TopLayer: imageMaterialExts,
  BGM: audioMaterialExts,
  EndFrame: endFrameVideoExts,
} as const;

export type MaterialUploadType = keyof typeof TYPE_TO_DIR;
type AuthedMaterialRequest = Request & { authAccount?: StoredUserAccount };
const MAX_CONCURRENT_MATERIAL_UPLOADS = Math.max(
  1,
  Math.min(4, Math.floor(Number(process.env.MAX_CONCURRENT_MATERIAL_UPLOADS || 2)) || 2),
);
let activeMaterialUploadCount = 0;

function resolveUploaderIdentity(req: Request) {
  const account = (req as AuthedMaterialRequest).authAccount;
  const nickname = String(account?.nickname || '').trim();
  const username = String(account?.username || '').trim();
  return {
    addedBy: nickname || username || '',
    createdByAccountId: String(account?.id || '').trim() || undefined,
  };
}

export function getMaterialUploadGuardState() {
  return {
    active: activeMaterialUploadCount,
    limit: MAX_CONCURRENT_MATERIAL_UPLOADS,
  };
}

export function tryAcquireMaterialUploadSlot() {
  if (activeMaterialUploadCount >= MAX_CONCURRENT_MATERIAL_UPLOADS) {
    return null;
  }
  activeMaterialUploadCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeMaterialUploadCount = Math.max(0, activeMaterialUploadCount - 1);
  };
}

function sanitizeSubfolder(s: string): string {
  const t = s.trim();
  if (!t) return '';
  return t
    .replace(/[/\\]/g, '')
    .replace(/\.{2,}/g, '')
    .slice(0, 64);
}

function uniqueDestPath(dir: string, filename: string, reserved = new Set<string>()): string {
  let dest = path.join(dir, filename);
  if (!fs.existsSync(dest) && !reserved.has(dest)) return dest;
  const ext = path.extname(filename);
  const base = path.basename(filename, ext);
  let n = 1;
  let candidate: string;
  do {
    candidate = path.join(dir, `${base}_${n}${ext}`);
    n += 1;
  } while (fs.existsSync(candidate) || reserved.has(candidate));
  return candidate;
}

/** 文件名非法字符（跨平台）；拉丁/中日韩/标点等其余字符一律保留 */
const FILENAME_META_INVALID = /[/\\:?*<>"|\x00-\x1f]/g;

/** 成片素材文件名：沿用用户上传的主文件名（仅删路径非法字符），避免把合法 Unicode 误替换成 `_` */
export function sanitizeMaterialFilenameStem(originalBase: string): string {
  const t = String(originalBase || '')
    .normalize('NFC')
    .replace(FILENAME_META_INVALID, '')
    .trim();
  /** 去掉仅由路径分隔符构成的无意义首尾 */
  const noTrail = t.replace(/[.\u3000\s]+$/u, '').replace(/^\.+/u, '');
  if (!noTrail.length) return '';
  return noTrail.slice(0, 200);
}

function safeFilename(original: string, ext: string): string {
  const rawBase = path.basename(original, path.extname(original));
  const stem = sanitizeMaterialFilenameStem(rawBase);
  return (stem || `upload_${Date.now()}`) + ext;
}

function safeNameFromInput(name: string, fallback: string, ext: string): string {
  const raw = String(name || '').trim() || fallback;
  return safeFilename(raw, ext);
}

function allowedExtsList(set: Set<string>): string {
  return [...set].join(' ');
}

function cleanupTempFiles(files: Array<Pick<Express.Multer.File, 'path'>>) {
  for (const file of files) {
    try {
      if (file.path) fs.unlinkSync(file.path);
    } catch {
      /* ignore cleanup errors */
    }
  }
}

function currentCategoryFromPath(baseDir: string, filepath: string): string {
  const relative = path.relative(baseDir, filepath);
  const parts = relative.split(path.sep).filter(Boolean);
  if (parts.length > 1) return parts[0];
  return '其他';
}

function sanitizeMaterialCategory(type: MaterialUploadType, raw: string, fallback?: string): string {
  const value = String(raw || '').trim();
  if (type === 'Background' || type === 'BGM') {
    const allowed = allowedStoryCategoriesSet();
    if (!value) return fallback && allowed.has(fallback) ? fallback : '';
    if (value === '其他') return '';
    if (!allowed.has(value)) {
      throw new Error('背景图和 BGM 只能修改为既定风格分类（见全局题材设置）。');
    }
    return value;
  }
  if (type === 'TopLayer' || type === 'EndFrame') {
    return '';
  }
  if (value === '其他') return '';
  return sanitizeSubfolder(value);
}

function resolveMaterialById(materialId: string) {
  const relative = base64UrlDecode(materialId);
  const filepath = safeRelative(materialRoot, path.join(materialRoot, relative));
  if (!fs.existsSync(filepath) || !fs.statSync(filepath).isFile()) {
    throw new Error('所选素材不存在。');
  }
  const baseDir = (
    isWithinDir(backgroundLibraryDir, filepath)
      ? backgroundLibraryDir
      : isWithinDir(bgmLibraryDir, filepath)
        ? bgmLibraryDir
        : isWithinDir(topLayerLibraryDir, filepath)
          ? topLayerLibraryDir
          : isWithinDir(endFrameLibraryDir, filepath)
            ? endFrameLibraryDir
            : null
  );
  if (!baseDir) {
    throw new Error('素材资源不在允许访问的白名单目录内。');
  }
  const type = Object.entries(TYPE_TO_DIR).find(([, dir]) => dir === baseDir)?.[0] as MaterialUploadType | undefined;
  if (!type) {
    throw new Error('无法识别素材类型。');
  }
  return {
    type,
    baseDir,
    filepath,
    ext: path.extname(filepath).toLowerCase(),
    basename: path.basename(filepath, path.extname(filepath)),
    category: currentCategoryFromPath(baseDir, filepath),
  };
}

export function materialUploadHandler(req: Request, res: Response): void {
  const type = String(req.body?.type || '').trim() as MaterialUploadType;
  if (!['Background', 'BGM', 'EndFrame', 'TopLayer'].includes(type)) {
    res.status(400).json({ error: '无效素材类型，请从资源库内选择：背景图 / BGM / 尾帧 / 顶层图。' });
    return;
  }

  const baseDir = TYPE_TO_DIR[type];
  const files = req.files;
  if (!Array.isArray(files) || files.length === 0) {
    res.status(400).json({ error: '未选择任何文件。' });
    return;
  }

  const allowed = TYPE_TO_EXTS[type];
  const saved: string[] = [];
  const movedFiles: string[] = [];
  const uploadedFiles = files as Express.Multer.File[];
  const uploaderIdentity = resolveUploaderIdentity(req);

  try {
    const requestedCategory = Object.prototype.hasOwnProperty.call(req.body || {}, 'category')
      ? String(req.body?.category || '')
      : '';
    const targetCategory = sanitizeMaterialCategory(type, requestedCategory);
    const targetDir = targetCategory ? path.join(baseDir, targetCategory) : baseDir;
    const safeTarget = path.resolve(targetDir);
    if (!isWithinDir(baseDir, safeTarget)) {
      throw new Error('子分类名称无效。');
    }
    const reservedPaths = new Set<string>();
    const plannedFiles = uploadedFiles.map((file) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (!ext || !allowed.has(ext)) {
        throw new Error(`文件「${file.originalname}」扩展名与当前资源库不符，允许：${allowedExtsList(allowed)}`);
      }
      const name = safeFilename(file.originalname, ext);
      const finalPath = uniqueDestPath(safeTarget, name, reservedPaths);
      if (!isWithinDir(baseDir, finalPath)) {
        throw new Error('写入路径校验失败');
      }
      if (!file.path || !fs.existsSync(file.path) || fs.statSync(file.path).size <= 0) {
        throw new Error(`文件「${file.originalname}」为空，已跳过。`);
      }
      reservedPaths.add(finalPath);
      return { file, finalPath };
    });

    fs.mkdirSync(safeTarget, { recursive: true });
    for (const { file, finalPath } of plannedFiles) {
      try {
        fs.renameSync(file.path, finalPath);
      } catch {
        fs.copyFileSync(file.path, finalPath);
        fs.unlinkSync(file.path);
      }
      movedFiles.push(finalPath);
      saved.push(path.relative(materialRoot, finalPath).replace(/\\/g, '/'));
    }
  } catch (e) {
    cleanupTempFiles(uploadedFiles);
    for (const file of movedFiles) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* ignore rollback errors */
      }
    }
    res.status(400).json({ error: e instanceof Error ? e.message : '保存失败' });
    return;
  }

  for (const file of movedFiles) {
    upsertIndexedMaterialEntry(file, uploaderIdentity);
  }
  invalidateMaterialIndex();
  res.json({ ok: true, saved: saved.length, files: saved });
}

export function materialUpdateHandler(req: Request, res: Response): void {
  const encodedId = String(req.params?.id || '').trim();
  if (!encodedId) {
    res.status(400).json({ error: '缺少素材 ID。' });
    return;
  }

  const uploadedFile = req.file as Express.Multer.File | undefined;
  try {
    const material = resolveMaterialById(encodedId);
    const allowed = TYPE_TO_EXTS[material.type];
    const requestedCategoryRaw = Object.prototype.hasOwnProperty.call(req.body || {}, 'category')
      ? String(req.body?.category || '')
      : material.category;
    const targetCategory = sanitizeMaterialCategory(material.type, requestedCategoryRaw, material.category);
    const targetDir = targetCategory ? path.join(material.baseDir, targetCategory) : material.baseDir;
    const safeTargetDir = path.resolve(targetDir);
    if (!isWithinDir(material.baseDir, safeTargetDir)) {
      throw new Error('目标分类无效。');
    }

    const nextExt = uploadedFile ? path.extname(uploadedFile.originalname).toLowerCase() : material.ext;
    if (!nextExt || !allowed.has(nextExt)) {
      throw new Error(`替换文件扩展名与当前资源库不符，允许：${allowedExtsList(allowed)}`);
    }
    const requestedName = Object.prototype.hasOwnProperty.call(req.body || {}, 'name')
      ? String(req.body?.name || '')
      : material.basename;
    const targetFilename = safeNameFromInput(requestedName, material.basename, nextExt);
    const targetPath = path.join(safeTargetDir, targetFilename);
    if (!isWithinDir(material.baseDir, targetPath)) {
      throw new Error('目标路径无效。');
    }
    if (targetPath !== material.filepath && fs.existsSync(targetPath)) {
      throw new Error('同分类下已存在同名素材，请先修改名称。');
    }

    fs.mkdirSync(safeTargetDir, { recursive: true });
    if (uploadedFile) {
      if (!uploadedFile.path || !fs.existsSync(uploadedFile.path) || fs.statSync(uploadedFile.path).size <= 0) {
        throw new Error(`文件「${uploadedFile.originalname}」为空，无法替换。`);
      }
      try {
        fs.renameSync(uploadedFile.path, targetPath);
      } catch {
        fs.copyFileSync(uploadedFile.path, targetPath);
        fs.unlinkSync(uploadedFile.path);
      }
      if (targetPath !== material.filepath && fs.existsSync(material.filepath)) {
        fs.unlinkSync(material.filepath);
      }
    } else if (targetPath !== material.filepath) {
      fs.renameSync(material.filepath, targetPath);
    }

    upsertIndexedMaterialEntry(targetPath, { previousFilepath: material.filepath });
    invalidateMaterialIndex();
    res.json({ ok: true });
  } catch (e) {
    cleanupTempFiles(uploadedFile ? [uploadedFile] : []);
    res.status(400).json({ error: e instanceof Error ? e.message : '素材更新失败' });
  }
}

export function materialDeleteHandler(req: Request, res: Response): void {
  const encodedId = String(req.params?.id || '').trim();
  if (!encodedId) {
    res.status(400).json({ error: '缺少素材 ID。' });
    return;
  }

  try {
    const material = resolveMaterialById(encodedId);
    fs.unlinkSync(material.filepath);
    invalidateMaterialIndex();
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '素材删除失败' });
  }
}
