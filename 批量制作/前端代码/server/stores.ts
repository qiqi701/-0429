import fs from 'fs';
import path from 'path';
import { DEFAULT_AI_TEMPLATES, DEFAULT_DISTRIBUTION_RECORDS, createDefaultUserAccounts } from './seeds';
import type { AIPromptTemplate, BatchVideoTemplate, DistributionRecord } from '../shared/types';
import type { StoredAuthSession, StoredUserAccount } from './auth';
import { ensurePrimaryAccount, normalizeStoredUserAccount, rotateLegacyPasswordIfNeeded } from './auth';
import { paths, aiTemplateStoreFile, authSessionStoreFile, batchVideoTemplateStoreFile, userAccountStoreFile, distributionRecordStoreFile } from './config';
import { cloneSeed, fileExists, writeJsonFileAtomicSync } from './lib/fsutil';

const localStateDir = paths.localStateDir;

function ensureLocalStateDir() {
  fs.mkdirSync(localStateDir, { recursive: true });
}

export class JsonStoreError extends Error {
  filename: string;
  filePath: string;

  constructor(filename: string, filePath: string, message: string) {
    super(message);
    this.name = 'JsonStoreError';
    this.filename = filename;
    this.filePath = filePath;
  }
}

export function readJsonStore<T>(filename: string, seed: T): T {
  ensureLocalStateDir();
  const storePath = path.join(localStateDir, filename);
  if (!fileExists(storePath)) {
    const seeded = cloneSeed(seed);
    writeJsonFileAtomicSync(storePath, seeded);
    return seeded;
  }

  try {
    return JSON.parse(fs.readFileSync(storePath, 'utf-8')) as T;
  } catch (error) {
    throw new JsonStoreError(
      filename,
      storePath,
      `本地数据文件已损坏，已停止自动覆盖：${storePath}。请先修复、恢复备份，或确认后手动删除该文件。${error instanceof Error && error.message ? ` 原因：${error.message}` : ''}`,
    );
  }
}

export function writeJsonStore<T>(filename: string, value: T): T {
  ensureLocalStateDir();
  const storePath = path.join(localStateDir, filename);
  writeJsonFileAtomicSync(storePath, value);
  return value;
}

export function listAiTemplatesStore() {
  return readJsonStore<AIPromptTemplate[]>(aiTemplateStoreFile, DEFAULT_AI_TEMPLATES);
}

export function listBatchVideoTemplatesStore() {
  return readJsonStore<BatchVideoTemplate[]>(batchVideoTemplateStoreFile, []);
}

export function listUserAccountsStore() {
  ensureLocalStateDir();
  const storePath = path.join(localStateDir, userAccountStoreFile);
  const raw = fileExists(storePath)
    ? readJsonStore<StoredUserAccount[]>(userAccountStoreFile, [])
    : writeJsonStore(userAccountStoreFile, createDefaultUserAccounts());
  const normalized = ensurePrimaryAccount(
    raw
      .map((item) => normalizeStoredUserAccount(item))
      .map((item) => rotateLegacyPasswordIfNeeded(item))
      .filter((item) => item.id && item.username),
  );
  const changed = JSON.stringify(raw) !== JSON.stringify(normalized);
  if (changed) {
    writeJsonStore(userAccountStoreFile, normalized);
  }
  return normalized;
}

export function listAuthSessionsStore() {
  const raw = readJsonStore<StoredAuthSession[]>(authSessionStoreFile, []);
  const now = Date.now();
  const normalized = raw.filter((item) => {
    const expiresAtMs = Date.parse(String(item.expiresAt || ''));
    return Number.isFinite(expiresAtMs) && expiresAtMs > now && item.accountId && item.tokenHash;
  });
  if (normalized.length !== raw.length) {
    writeJsonStore(authSessionStoreFile, normalized);
  }
  return normalized;
}

export function listDistributionRecordsStore() {
  return readJsonStore<DistributionRecord[]>(distributionRecordStoreFile, DEFAULT_DISTRIBUTION_RECORDS);
}

export function nextNumericId(items: Array<{ id: string }>) {
  return String(
    Math.max(
      0,
      ...items
        .map((item) => Number(item.id))
        .filter((value) => Number.isFinite(value)),
    ) + 1,
  );
}
