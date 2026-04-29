import path from 'path';

const activeAiChapterLocks = new Map<string, string>();

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeAiChapterLockKey(file: string): string {
  return path.resolve(String(file || ''));
}

export function getAiChapterLockOwner(file: string): string | null {
  return activeAiChapterLocks.get(normalizeAiChapterLockKey(file)) || null;
}

export function tryAcquireAiChapterLock(file: string, owner: string): boolean {
  const key = normalizeAiChapterLockKey(file);
  const current = activeAiChapterLocks.get(key);
  if (!current) {
    activeAiChapterLocks.set(key, owner);
    return true;
  }
  return current === owner;
}

export function releaseAiChapterLock(file: string, owner?: string): void {
  const key = normalizeAiChapterLockKey(file);
  const current = activeAiChapterLocks.get(key);
  if (!current) return;
  if (!owner || current === owner) {
    activeAiChapterLocks.delete(key);
  }
}

export async function waitForAiChapterLock(
  file: string,
  owner: string,
  options?: { timeoutMs?: number; retryMs?: number },
): Promise<boolean> {
  const timeoutMs = Math.max(1000, options?.timeoutMs ?? 5 * 60 * 1000);
  const retryMs = Math.max(100, options?.retryMs ?? 1000);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (tryAcquireAiChapterLock(file, owner)) {
      return true;
    }
    await sleep(retryMs);
  }
  return false;
}
