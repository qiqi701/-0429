/**
 * 与 BFF 一致的展示时间：「YYYY-MM-DD HH:mm:ss」按东八区解析；纯日期按当日 00:00 东八区。
 */
export function parseListTimeMs(s: string | undefined): number {
  if (!s || typeof s !== 'string') return 0;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    const t = Date.parse(`${s.replace(' ', 'T')}+08:00`);
    return Number.isFinite(t) ? t : 0;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}T00:00:00+08:00`);
    return Number.isFinite(t) ? t : 0;
  }
  const normalized = s.includes('T') ? s : s.replace(' ', 'T');
  const t = Date.parse(normalized);
  return Number.isFinite(t) ? t : 0;
}

export function productionTaskRecencyMs(task: { createdAt?: string; completedAt?: string }): number {
  return Math.max(parseListTimeMs(task.createdAt), parseListTimeMs(task.completedAt));
}

export function bookRecencyMs(book: {
  onShelfTime?: string;
  importedAt?: string;
  addedAt?: string;
  lastUpdated?: string;
}): number {
  return Math.max(
    parseListTimeMs(book.onShelfTime),
    parseListTimeMs(book.importedAt),
    parseListTimeMs(book.addedAt),
    parseListTimeMs(book.lastUpdated),
  );
}

export function tomatoNovelRecencyMs(novel: {
  onShelfTime?: string;
  latestUpdateTime?: string;
  firstSeen?: string;
}): number {
  return Math.max(
    parseListTimeMs(novel.onShelfTime),
    parseListTimeMs(novel.latestUpdateTime),
    parseListTimeMs(novel.firstSeen),
  );
}

export function materialRecencyMs(m: { createdAt?: string; updatedAt?: string }): number {
  return Math.max(parseListTimeMs(m.createdAt), parseListTimeMs(m.updatedAt));
}

/** 最新时间在上方：降序 */
export function sortByLatestTimeDesc<T>(items: readonly T[], getMs: (item: T) => number): T[] {
  return [...items].sort((a, b) => getMs(b) - getMs(a));
}
