import fs from 'fs';
import path from 'path';
import type { Material } from '../shared/types';
import { END_FRAME_LIBRARY_LABEL, TOP_LAYER_LIBRARY_LABEL } from '../shared/materialLibrary';
import { paths, materialIndexStoreFile, materialRoot, backgroundLibraryDir, bgmLibraryDir, topLayerLibraryDir, endFrameLibraryDir } from './config';
import { base64UrlEncode, fileExists, isWithinDir, walkFiles, writeJsonFileAtomicSync } from './lib/fsutil';
import { localDateTimeText, materialRecencyMs } from './lib/time';
import { listUserAccountsStore } from './stores';

const imageMaterialExts = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const audioMaterialExts = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac']);
const endFrameVideoExts = new Set(['.mp4', '.mov', '.m4v']);

type MaterialType = Material['type'];

interface MaterialIndexEntry extends Material {
  file: string;
  size: number;
  mtimeMs: number;
  createdByAccountId?: string;
}

interface MaterialIndexStore {
  version: 1;
  entries: MaterialIndexEntry[];
}

let materialCache: MaterialIndexStore | null = null;

function storePath() {
  return path.join(paths.localStateDir, materialIndexStoreFile);
}

function ensureLocalStateDir() {
  fs.mkdirSync(paths.localStateDir, { recursive: true });
}

function assetUrl(filepath: string) {
  return `/api/assets?id=${encodeURIComponent(base64UrlEncode(path.relative(materialRoot, filepath)))}`;
}

function buildUploaderMaps() {
  const accounts = listUserAccountsStore();
  const aliasToName = new Map<string, string>();
  const accountIdToName = new Map<string, string>();
  let primaryAccountDisplayName = '主账号';
  for (const account of accounts) {
    const nickname = String(account.nickname || '').trim();
    const username = String(account.username || '').trim();
    const displayName = nickname || username;
    if (account.accountType === 'Primary' && displayName) {
      primaryAccountDisplayName = displayName;
    }
    if (account.id && displayName) {
      accountIdToName.set(String(account.id), displayName);
    }
    if (nickname) {
      aliasToName.set(nickname.toLowerCase(), nickname);
    }
    if (username) {
      aliasToName.set(username.toLowerCase(), displayName);
    }
  }
  return { aliasToName, accountIdToName, primaryAccountDisplayName };
}

function normalizeAddedBy(
  raw: string | undefined,
  createdByAccountId: string | undefined,
  uploaderMaps: ReturnType<typeof buildUploaderMaps>,
) {
  const value = String(raw || '').trim();
  const accountId = String(createdByAccountId || '').trim();
  if (accountId && uploaderMaps.accountIdToName.has(accountId)) {
    return uploaderMaps.accountIdToName.get(accountId) || '';
  }
  if (!value) return uploaderMaps.primaryAccountDisplayName;
  return uploaderMaps.aliasToName.get(value.toLowerCase()) || uploaderMaps.primaryAccountDisplayName;
}

function parentCategory(filepath: string) {
  const parentName = path.basename(path.dirname(filepath));
  return parentName === path.basename(materialRoot) ? '其他' : parentName;
}

function materialCategory(type: MaterialType, filepath: string) {
  if (type === 'TopLayer') return TOP_LAYER_LIBRARY_LABEL;
  if (type === 'EndFrame') return END_FRAME_LIBRARY_LABEL;
  return parentCategory(filepath);
}

function detectMaterialType(filepath: string): MaterialType | null {
  if (isWithinDir(backgroundLibraryDir, filepath)) return 'Background';
  if (isWithinDir(bgmLibraryDir, filepath)) return 'BGM';
  if (isWithinDir(topLayerLibraryDir, filepath)) return 'TopLayer';
  if (isWithinDir(endFrameLibraryDir, filepath)) return 'EndFrame';
  return null;
}

function buildEntry(
  filepath: string,
  options: {
    addedBy?: string;
    createdByAccountId?: string;
    uploaderMaps?: ReturnType<typeof buildUploaderMaps>;
  } = {},
): MaterialIndexEntry | null {
  const type = detectMaterialType(filepath);
  if (!type) return null;
  const stat = fs.statSync(filepath);
  const relative = path.relative(materialRoot, filepath);
  const uploaderMaps = options.uploaderMaps || buildUploaderMaps();
  return {
    id: base64UrlEncode(relative),
    file: filepath,
    type,
    name: path.basename(filepath, path.extname(filepath)),
    url: assetUrl(filepath),
    thumbnail: type === 'BGM' ? undefined : assetUrl(filepath),
    category: materialCategory(type, filepath),
    useCount: 0,
    status: 'Approved',
    addedBy: normalizeAddedBy(options.addedBy, options.createdByAccountId, uploaderMaps),
    createdAt: localDateTimeText(stat.birthtime),
    updatedAt: localDateTimeText(stat.mtime),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    createdByAccountId: String(options.createdByAccountId || '').trim() || undefined,
  };
}

function readStore(): MaterialIndexStore {
  ensureLocalStateDir();
  const file = storePath();
  if (!fs.existsSync(file)) return { version: 1, entries: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (raw && raw.version === 1 && Array.isArray(raw.entries)) return raw as MaterialIndexStore;
  } catch {}
  return { version: 1, entries: [] };
}

function writeStore(store: MaterialIndexStore) {
  ensureLocalStateDir();
  writeJsonFileAtomicSync(storePath(), store);
}

function allMaterialFiles() {
  return [
    ...walkFiles(backgroundLibraryDir, imageMaterialExts),
    ...walkFiles(bgmLibraryDir, audioMaterialExts),
    ...walkFiles(topLayerLibraryDir, imageMaterialExts),
    ...walkFiles(endFrameLibraryDir, endFrameVideoExts),
  ];
}

export function invalidateMaterialIndex() {
  materialCache = null;
}

export function upsertIndexedMaterialEntry(
  filepath: string,
  options: { addedBy?: string; createdByAccountId?: string; previousFilepath?: string } = {},
) {
  if (!fileExists(filepath)) return;
  const uploaderMaps = buildUploaderMaps();
  const store = materialCache || readStore();
  const previousFilepath = options.previousFilepath ? path.resolve(options.previousFilepath) : undefined;
  const normalizedFilepath = path.resolve(filepath);
  const previousEntry =
    store.entries.find((entry) => path.resolve(entry.file) === normalizedFilepath) ||
    (previousFilepath
      ? store.entries.find((entry) => path.resolve(entry.file) === previousFilepath)
      : undefined);
  const rebuilt = buildEntry(normalizedFilepath, {
    addedBy: options.addedBy ?? previousEntry?.addedBy,
    createdByAccountId: options.createdByAccountId ?? previousEntry?.createdByAccountId,
    uploaderMaps,
  });
  if (!rebuilt) return;
  const nextEntries = store.entries.filter((entry) => {
    const entryPath = path.resolve(entry.file);
    return entryPath !== normalizedFilepath && entryPath !== previousFilepath;
  });
  nextEntries.push({
    ...previousEntry,
    ...rebuilt,
  });
  const nextStore: MaterialIndexStore = { version: 1, entries: nextEntries };
  materialCache = nextStore;
  writeStore(nextStore);
}

export function listIndexedMaterials(): Material[] {
  const currentFiles = allMaterialFiles();
  const store = materialCache || readStore();
  const prevByFile = new Map(store.entries.map((entry) => [entry.file, entry]));
  const uploaderMaps = buildUploaderMaps();
  const nextEntries: MaterialIndexEntry[] = [];

  for (const file of currentFiles) {
    if (!fileExists(file)) continue;
    const stat = fs.statSync(file);
    const existing = prevByFile.get(file);
    if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
      const rebuilt = buildEntry(file, {
        addedBy: existing.addedBy,
        createdByAccountId: existing.createdByAccountId,
        uploaderMaps,
      });
      if (rebuilt) {
        nextEntries.push({
          ...existing,
          name: rebuilt.name,
          category: rebuilt.category,
          url: rebuilt.url,
          thumbnail: rebuilt.thumbnail,
          updatedAt: rebuilt.updatedAt,
          addedBy: rebuilt.addedBy,
        });
      } else {
        nextEntries.push(existing);
      }
      continue;
    }
    const rebuilt = buildEntry(file, {
      addedBy: existing?.addedBy,
      createdByAccountId: existing?.createdByAccountId,
      uploaderMaps,
    });
    if (rebuilt) nextEntries.push(rebuilt);
  }

  const nextStore: MaterialIndexStore = { version: 1, entries: nextEntries };
  materialCache = nextStore;
  writeStore(nextStore);
  return [...nextEntries].sort((a, b) => materialRecencyMs(b) - materialRecencyMs(a));
}
