const BEIJING_TZ = 'Asia/Shanghai';

function pickFormatParts(parts: Intl.DateTimeFormatPart[], type: string): string {
  return parts.find((p) => p.type === type)?.value ?? '00';
}

export function formatDateInBeijing(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BEIJING_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return `${pickFormatParts(parts, 'year')}-${pickFormatParts(parts, 'month')}-${pickFormatParts(parts, 'day')}`;
}

export function formatDateTimeInBeijing(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BEIJING_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  return `${pickFormatParts(parts, 'year')}-${pickFormatParts(parts, 'month')}-${pickFormatParts(parts, 'day')} ${pickFormatParts(parts, 'hour')}:${pickFormatParts(parts, 'minute')}:${pickFormatParts(parts, 'second')}`;
}

export function localDateText(date = new Date()): string {
  return formatDateInBeijing(date);
}

export function localDateTimeText(date = new Date()): string {
  return formatDateTimeInBeijing(date);
}

export function nowText(): string {
  return formatDateTimeInBeijing(new Date());
}

/** 列表时间统一按东八区解析（与接口展示一致） */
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

export function novelBookRecencyMs(book: { onShelfTime?: string; latestUpdateTime?: string; firstSeen?: string }): number {
  return Math.max(
    parseListTimeMs(String(book.onShelfTime || '')),
    parseListTimeMs(String(book.latestUpdateTime || '')),
    parseListTimeMs(String(book.firstSeen || '')),
  );
}

export function materialRecencyMs(m: { updatedAt?: string; createdAt?: string }): number {
  return Math.max(parseListTimeMs(m.updatedAt), parseListTimeMs(m.createdAt));
}

export function videoTaskRecencyMs(task: { createdAt?: string; completedAt?: string }): number {
  return Math.max(parseListTimeMs(task.createdAt), parseListTimeMs(task.completedAt));
}
