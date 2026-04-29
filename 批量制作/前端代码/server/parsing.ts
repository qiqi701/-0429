import path from 'path';

export function firstMatch(content: string, pattern: RegExp, fallback = ''): string {
  return content.match(pattern)?.[1]?.trim() || fallback;
}

export function normalizeSourceBookId(value: string): string {
  return value.trim().replace(/^(?:Fanqie|QiMao|Local)_/i, '');
}

export function normalizeTitle(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[《》「」『』“”"'`.,，。！？、：:；;\s_-]/g, '')
    .toLowerCase();
}

export function safeNovelFilename(value: string): string {
  return value
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .slice(0, 50) || '未命名小说';
}

export function extractNovelSourceId(content: string, fallback = ''): string {
  return firstMatch(content, /^(?:书籍\s*ID|BookID)[:：]\s*(.+)$/im, fallback);
}

export function extractNovelImportedAt(content: string, fallback = ''): string {
  return firstMatch(content, /^(?:导出时间|下载时间)[:：]\s*(.+)$/im, fallback);
}

export function extractNovelOnShelfTime(content: string, fallback = ''): string {
  return firstMatch(content, /^上架时间[:：]\s*(.+)$/im, fallback);
}

export function extractDateOnly(value: string, fallback = ''): string {
  const match = String(value || '').match(/(\d{4}-\d{2}-\d{2})/);
  return match?.[1] || fallback;
}

export function deriveShelfDateFromFilename(filename: string, importedAt: string, fallback = ''): string {
  const exactDate = filename.match(/_(\d{4}-\d{2}-\d{2})$/)?.[1];
  if (exactDate) return exactDate;

  const shortDate = filename.match(/_(\d{4})$/)?.[1];
  if (shortDate) {
    const year = (importedAt.match(/^(\d{4})/) || [])[1] || String(new Date().getFullYear());
    return `${year}-${shortDate.slice(0, 2)}-${shortDate.slice(2, 4)}`;
  }

  return fallback;
}

export function extractNovelCategory(content: string, fallback = ''): string {
  return firstMatch(content, /^(?:标签|分类)[:：]\s*(.+)$/im, fallback);
}

export function extractNovelWordCount(content: string, fallback = 0): number {
  const raw = firstMatch(content, /^字数[:：]\s*([\d,，]+)\s*字?/im, '');
  const value = Number(raw.replace(/[，,]/g, ''));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function inferNovelSource(content: string, filename: string): 'Fanqie' | 'QiMao' | 'Local' {
  const header = content.slice(0, 1000);
  const sample = `${filename}\n${header}`;
  if (
    /^源[:：]\s*其他平台\/手动粘贴/im.test(sample) ||
    /_其他平台导入_/i.test(filename)
  ) {
    return 'Local';
  }
  if (/^源[:：]\s*七猫/im.test(sample) || /七猫 IAA/i.test(sample) || /_七猫新书_/i.test(filename)) {
    return 'QiMao';
  }
  return 'Fanqie';
}

export function parseNovelFilenameInfo(file: string) {
  const stem = path.basename(file, path.extname(file));
  const match = stem.match(/^(\d+)_(.+?)_(.+?)_(.+)$/);
  if (!match) return null;
  return {
    seq: match[1].padStart(3, '0'),
    title: match[2],
  };
}

export function platformLabelFromSource(source?: string) {
  if (source === 'QiMao') return '七猫';
  if (source === 'Fanqie') return '番茄';
  if (source === 'Local') return '其他';
  return undefined;
}

export function normalizePlatformLabel(value: unknown) {
  const text = String(value || '').trim();
  if (!text) return undefined;
  if (/qimao|七猫/i.test(text)) return '七猫';
  if (/fanqie|番茄/i.test(text)) return '番茄';
  return text;
}
