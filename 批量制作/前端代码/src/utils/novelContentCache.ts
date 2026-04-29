export interface CachedNovelContent {
  content: string;
  file: string;
  title?: string;
  sourceBookId?: string;
  source?: 'Fanqie' | 'QiMao' | 'JiuZhou' | 'Local';
  platform?: string;
  styleCategory?: string | null;
  categoryText?: string;
  /** 与阅读页同一套规则预解析的章节号；有服务端字段时以全文为准 */
  chapterNos?: number[];
  fullLength?: number;
  contentTruncated?: boolean;
}

const CACHE_PREFIX = 'novel-content-cache:v1:';
const memoryCache = new Map<string, CachedNovelContent>();

function normalizeLookupKey(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s《》"'“”‘’，。！？、：:；;（）()\[\]【】\-_.]/g, '');
}

function buildCacheKeys(payload: { title?: string; sourceBookId?: string }, fallbackKey?: string) {
  const keys = new Set<string>();
  const sourceBookId = String(payload.sourceBookId || '').trim();
  const title = String(payload.title || '').trim();
  if (sourceBookId) keys.add(normalizeLookupKey(sourceBookId));
  if (title) keys.add(normalizeLookupKey(title));
  if (fallbackKey) {
    const normalized = normalizeLookupKey(fallbackKey);
    if (normalized) keys.add(normalized);
  }
  return Array.from(keys).filter(Boolean);
}

export function saveNovelContentCache(payload: CachedNovelContent, fallbackKey?: string) {
  const keys = buildCacheKeys(payload, fallbackKey);
  if (keys.length === 0) return;
  for (const key of keys) {
    memoryCache.set(key, payload);
    try {
      sessionStorage.setItem(`${CACHE_PREFIX}${key}`, JSON.stringify(payload));
    } catch {
      /* ignore quota/session issues */
    }
  }
}

export function clearNovelContentCache(params: { bookId?: string; title?: string }) {
  const keys = buildCacheKeys({ sourceBookId: params.bookId, title: params.title });
  for (const key of keys) {
    memoryCache.delete(key);
    try {
      sessionStorage.removeItem(`${CACHE_PREFIX}${key}`);
    } catch {
      /* ignore */
    }
  }
}

export function getNovelContentCache(params: { bookId?: string; title?: string }) {
  const keys = buildCacheKeys({ sourceBookId: params.bookId, title: params.title });
  for (const key of keys) {
    const mem = memoryCache.get(key);
    if (mem) return mem;
    try {
      const raw = sessionStorage.getItem(`${CACHE_PREFIX}${key}`);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as CachedNovelContent;
      if (parsed && typeof parsed === 'object' && typeof parsed.content === 'string') {
        memoryCache.set(key, parsed);
        return parsed;
      }
    } catch {
      /* ignore bad cache */
    }
  }
  return null;
}
