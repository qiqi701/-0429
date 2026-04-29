import fs from 'fs';
import path from 'path';
import { listIndexedMaterials } from './materialIndex';
import { END_FRAME_LIBRARY_LABEL, TOP_LAYER_LIBRARY_LABEL } from '../shared/materialLibrary';
import {
  materialRoot,
  backgroundLibraryDir,
  bgmLibraryDir,
  topLayerLibraryDir,
  endFrameLibraryDir,
} from './config';
import { fileExists, base64UrlEncode, base64UrlDecode, isWithinDir, walkFiles, safeRelative } from './lib/fsutil';
import { localDateTimeText, materialRecencyMs } from './lib/time';
import type { VideoLayoutPayload } from './types';

export { type VideoLayoutPayload } from './types';

export function parseVideoLayout(body: any): VideoLayoutPayload | undefined {
  const raw = body?.layout;
  if (!raw || typeof raw !== 'object') return undefined;
  const textTop = Number(raw.textTop);
  const textBottom = Number(raw.textBottom);
  const rollingWidth = Number(raw.rollingWidth);
  const speed = Number(raw.speed);
  const fontSize = Number(raw.fontSize);
  const lineSpacing = Number(raw.lineSpacing);
  const delaySec = raw.delaySec == null || raw.delaySec === '' ? undefined : Number(raw.delaySec);
  if (
    ![textTop, textBottom, rollingWidth, speed, fontSize, lineSpacing].every(
      (n) => typeof n === 'number' && Number.isFinite(n),
    )
  ) {
    return undefined;
  }
  if (textBottom <= textTop) return undefined;
  if (rollingWidth < 100 || rollingWidth > 720) return undefined;
  if (speed <= 0) return undefined;
  const firstLineYRaw = raw.firstLineY == null || raw.firstLineY === '' ? undefined : Number(raw.firstLineY);
  const layout: VideoLayoutPayload = {
    textTop: Math.round(textTop),
    textBottom: Math.round(textBottom),
    rollingWidth: Math.round(rollingWidth),
    speed,
    fontSize: Math.round(fontSize),
    lineSpacing: Math.round(lineSpacing),
  };
  if (
    firstLineYRaw != null &&
    Number.isFinite(firstLineYRaw) &&
    firstLineYRaw > textTop &&
    firstLineYRaw < textBottom
  ) {
    layout.firstLineY = Math.round(firstLineYRaw);
  }
  if (delaySec != null && Number.isFinite(delaySec) && delaySec >= 0) {
    layout.delaySec = delaySec;
  }
  return layout;
}

export function parseOptionalMaterialId(
  body: any,
  key: 'backgroundId' | 'topLayerId' | 'endFrameId' | 'bgmId',
): string | null | undefined {
  if (body == null || typeof body !== 'object' || !Object.prototype.hasOwnProperty.call(body, key)) {
    return undefined;
  }
  if (body[key] === null) {
    return null;
  }
  const value = String(body[key] ?? '').trim();
  return value || undefined;
}

export function resolveWhitelistedAssetPath(params: { id?: unknown; path?: unknown }): string {
  const encodedId = String(params.id || '').trim();
  const rawPath = String(params.path || '').trim();

  let resolved: string;
  if (encodedId) {
    resolved = safeRelative(materialRoot, path.join(materialRoot, base64UrlDecode(encodedId)));
  } else if (rawPath) {
    resolved = path.resolve(rawPath);
  } else {
    throw new Error('缺少素材资源标识。');
  }

  const allowedRoots = [backgroundLibraryDir, bgmLibraryDir, topLayerLibraryDir, endFrameLibraryDir];
  if (!allowedRoots.some((root) => isWithinDir(root, resolved))) {
    throw new Error('素材资源不在允许访问的白名单目录内。');
  }
  return resolved;
}

export function resolveLibraryMaterialPath(
  materialId: string,
  type: 'Background' | 'TopLayer' | 'EndFrame' | 'BGM',
) {
  const relative = base64UrlDecode(materialId);
  const resolved = safeRelative(materialRoot, path.join(materialRoot, relative));
  const libraryDir =
    type === 'Background'
      ? path.join(materialRoot, '背景图片')
      : type === 'TopLayer'
        ? topLayerLibraryDir
        : type === 'EndFrame'
          ? endFrameLibraryDir
          : bgmLibraryDir;
  if (!isWithinDir(libraryDir, resolved)) {
    throw new Error(
      type === 'Background'
        ? '背景图只能从 背景图片 中选择。'
        : type === 'TopLayer'
          ? `顶层图只能从 ${TOP_LAYER_LIBRARY_LABEL} 中选择。`
          : type === 'EndFrame'
            ? `尾帧视频只能从 ${END_FRAME_LIBRARY_LABEL} 中选择。`
            : '背景音乐只能从 背景音乐 库中选择。',
    );
  }
  if (!fileExists(resolved)) {
    throw new Error(
      type === 'Background'
        ? '所选背景图不存在。'
        : type === 'TopLayer'
          ? '所选顶层图不存在。'
          : type === 'EndFrame'
            ? '所选尾帧视频不存在。'
            : '所选背景音乐不存在。',
    );
  }
  return resolved;
}

function assetUrl(filepath: string) {
  return `/api/assets?id=${encodeURIComponent(base64UrlEncode(path.relative(materialRoot, filepath)))}`;
}

function materialFromFile(
  filepath: string,
  type: 'Background' | 'BGM' | 'EndFrame' | 'TopLayer',
  overrides: Partial<{
    id: string;
    name: string;
    category: string;
    addedBy: string;
  }> = {},
) {
  const stat = fs.statSync(filepath);
  const relative = path.relative(materialRoot, filepath);
  const parentName = path.basename(path.dirname(filepath));
  const defaultCategory =
    type === 'TopLayer'
      ? TOP_LAYER_LIBRARY_LABEL
      : type === 'EndFrame'
        ? END_FRAME_LIBRARY_LABEL
        : parentName === path.basename(materialRoot)
          ? '其他'
          : parentName;
  return {
    id: overrides.id || base64UrlEncode(relative),
    type,
    name: overrides.name || path.basename(filepath, path.extname(filepath)),
    url: assetUrl(filepath),
    thumbnail: type === 'BGM' ? undefined : assetUrl(filepath),
    category: overrides.category || defaultCategory,
    useCount: 0,
    status: 'Approved',
    addedBy: overrides.addedBy || '',
    createdAt: localDateTimeText(stat.birthtime),
    updatedAt: localDateTimeText(stat.mtime),
  };
}

/** 与上传校验 `materialUpload` 使用同一组扩展名 */
export const imageMaterialExts = new Set(['.jpg', '.jpeg', '.png', '.webp']);
export const audioMaterialExts = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac']);
export const endFrameVideoExts = new Set(['.mp4', '.mov', '.m4v']);

export function listMaterials() {
  return listIndexedMaterials();
}
