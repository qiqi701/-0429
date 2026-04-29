/**
 * 与「阅读详情」页一致的章节切分 + 为「制作」页提取可入队的章节号。
 * 制作页原先用 html 行扫描且只认「第N章」，与阅读页不同，会导致眼睛能看到章节、制作里却 0 章。
 *
 * --- 分节 / 章号规则（与 Python `模板制作/utils_text.py` 同源）---
 * 1) 行首「第…章…」为一大节；含全角数字；**「第1章 整本」** 为合法合并本标题（会参与章统计，非广告行则从 `isMetaChapterTitleLineForScan` 排除）。
 * 2) 合并本 **独立一行的** 纯数字仅在 **零填充格式**（如 `01`、`002`，可全角 `０１`）时作分节；以及导出/工具产生的 **`分章10`、`分章11`** 整行，**一律**作分节、**不**再按全文字数限制。这样可以避开正文中孤立的 `33`、`66` 等误判。若某段导出只有「第1章 整本」而无前置 `01`，则钩子等正文会落在该大节内，属稿面结构而非字数限制。
 * 3) 节标题记为 `分章NN` 或 `第N章…`，由 `parseChapterNoFromSectionTitle` 解析章号。
 * 4) `extractChapterNumbersForProduction` 会合并分节标题章号 + 正文中行扫「第N章」行（若分节未解析出任何章号时兜底全文扫描）。
 */

/** 行首「第…章…」为一大章（含「第1章 整本」等；含全角数字） */
const RX_CHAPTER_D = /^第[一二三四五六七八九十百千万零两0-9０-９]+章/;
/** 独立一行的【第N章】 */
const RX_CHAPTER_BRA = /^【\s*第[一二三四五六七八九十百千万零两0-9０-９]+章\s*】/;
/** AI 切章/工具输出：仅保留真正像章节名的括号标题，避免把正文中的【朋友圈文案】误切成分节 */
const RX_BRAKET_LINE_TITLE = /^【\s*(?:序章|引子|楔子|前言|尾声|终章|后记|番外(?:篇)?|第[一二三四五六七八九十百千万零两0-9０-９]+章[^】]{0,40})\s*】\s*$/;
/** 独立一行 `分章10` 等（工具链与部分导出会写死该前缀，与上类同质） */
const RX_FENZHANG_LINE = /^分章(?:0[1-9]|[1-9]\d{0,3})$/;
/** 合并本行首「第N章 整本…」；也用于空壳节剔除 */
const RX_DIZHANG_WHOLE_BOOK_HEAD = /^第[一二三四五六七八九十百千万零两0-9０-９]+\s*章\s*整本/;

/** 行内全角 ０-９ → 半角 0-9，供「02」「０２」等分节行判定 */
function normalizeLineAsciiDigits(s: string): string {
  return s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xff10 + 0x30));
}

function isStandaloneNumericChapterMarker(s: string): boolean {
  const normalized = normalizeLineAsciiDigits(String(s || '').trim());
  if (!/^0\d{1,3}$/.test(normalized)) {
    return false;
  }
  return Number(normalized) >= 1;
}

export function novelBackendHtmlToDisplayPlain(raw: string): string {
  if (!raw) return '';
  let t = String(raw).replace(/^\uFEFF/, '');
  t = t.replace(/\r\n/g, '\n');
  t = t.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  t = t.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  t = t.replace(/<div[^>]*\sdata-fanqie-type="pay_tag"[^>]*><\/div>/gi, '');
  t = t.replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<\/p>\s*<p[^>]*>/gi, '\n');
  t = t.replace(/<p[^>]*>/gi, '');
  t = t.replace(/<\/p>/gi, '\n');
  t = t.replace(/<h[1-6][^>]*>/gi, '\n');
  t = t.replace(/<\/h[1-6]>/gi, '\n');
  t = t.replace(/<div[^>]*>/gi, '\n');
  t = t.replace(/<\/div>/gi, '\n');
  t = t.replace(/<[^>]+>/g, '');
  t = t
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"');
  const lines = t.split('\n').map((line) => {
    const s = line.trim();
    if (/^[-=]{4,}$/.test(s) || /^_{4,}$/.test(s)) {
      return '';
    }
    return line.trimEnd();
  });
  t = lines.join('\n');
  t = t.replace(/\n{4,}/g, '\n\n\n');
  return t.replace(/^\n+|\n+$/g, '').trim();
}

function isFrontMatterLine(line: string): boolean {
  const s = String(line || '').trim();
  if (!s) return true;
  if (/^《.+》$/.test(s)) return true;
  if (/^(作者|字数|标签|分类|上架时间|下载时间|导出时间|章节数|源|书籍\s*ID|书籍ID|BookID)[:：]/i.test(s)) {
    return true;
  }
  if (/^[=\-]{8,}$/.test(s)) return true;
  return false;
}

export function stripLeadingFrontMatterFromPlain(plain: string): string {
  const lines = String(plain || '').replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  let started = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!started) {
      if (isFrontMatterLine(trimmed)) continue;
      started = true;
    }
    kept.push(line);
  }

  return kept.join('\n').replace(/^\n+|\n+$/g, '').trim();
}

function stripLeadingIntroBlockFromPlain(plain: string): string {
  const lines = String(plain || '').replace(/\r\n/g, '\n').split('\n');
  const kept = [...lines];

  while (kept.length > 0) {
    const s = kept[0].trim();
    if (!s) {
      kept.shift();
      continue;
    }
    if (/^(导语|简介|前言|序言)(?:[:：].*)?$/i.test(s)) {
      const fullPlain = kept.join('\n');
      const nextHeadingIdx = kept.findIndex((line, index) => {
        if (index === 0) return false;
        return isDisplayChapterTitleLine(line, fullPlain.length, fullPlain);
      });
      if (nextHeadingIdx > 0) {
        return kept.slice(nextHeadingIdx).join('\n').replace(/^\n+|\n+$/g, '').trim();
      }
      kept.shift();
      continue;
    }
    break;
  }

  return kept.join('\n').replace(/^\n+|\n+$/g, '').trim();
}

function hasLeadingIntroBlock(plain: string): boolean {
  for (const line of String(plain || '').replace(/\r\n/g, '\n').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    return /^(导语|简介|前言|序言)(?:[:：].*)?$/i.test(s);
  }
  return false;
}

export function isDisplayChapterTitleLine(
  s: string,
  _fullPlainLength: number,
  _plainTextForGating?: string,
): boolean {
  const t = s.trim();
  if (!t) return false;
  if (RX_CHAPTER_D.test(t)) return true;
  if (RX_CHAPTER_BRA.test(t)) return true;
  if (RX_BRAKET_LINE_TITLE.test(t)) return true;
  const tDigits = normalizeLineAsciiDigits(t);
  if (RX_FENZHANG_LINE.test(tDigits)) return true;
  if (isStandaloneNumericChapterMarker(tDigits)) return true;
  return false;
}

/**
 * 按章节标题行切分（在**阅读纯文本**上操作）；与 NovelDetail 一致
 */
export function splitNovelContentByChapters(plain: string): { title: string; body: string }[] {
  const normalized = plain.replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return [{ title: '全文', body: '' }];
  }
  const fullLen = normalized.length;
  const lines = normalized.split('\n');
  const sections: { title: string; body: string }[] = [];
  const preamble: string[] = [];
  let currentTitle: string | null = null;
  const currentBody: string[] = [];

  for (const line of lines) {
    if (isDisplayChapterTitleLine(line, fullLen, normalized)) {
      if (currentTitle !== null) {
        sections.push({ title: currentTitle, body: currentBody.join('\n').trimEnd() });
        currentBody.length = 0;
      } else if (preamble.length) {
        const pre = preamble.join('\n').trim();
        if (pre) {
          sections.push({ title: '篇首 / 元信息', body: pre });
        }
        preamble.length = 0;
      }
      const t = line.trim();
      const tDigits = normalizeLineAsciiDigits(t);
      if (RX_FENZHANG_LINE.test(tDigits)) {
        currentTitle = tDigits;
      } else if (isStandaloneNumericChapterMarker(tDigits)) {
        currentTitle = `分章${tDigits}`;
      } else {
        currentTitle = t;
      }
    } else if (currentTitle === null) {
      preamble.push(line);
    } else {
      currentBody.push(line);
    }
  }

  if (currentTitle !== null) {
    sections.push({ title: currentTitle, body: currentBody.join('\n').trimEnd() });
  } else if (preamble.length) {
    sections.push({ title: '全文', body: preamble.join('\n').trim() });
  }

  const out = sections.length > 0 ? sections : [{ title: '全文', body: normalized.trim() }];
  return pruneEmptyDizhangZhengbenSections(out);
}

/** 平台常见「第N章 整本」占位行在 HTML 中未跟正文、导致空节；去掉以免与下一节同章号重复、合并本侧车多一节空壳 */
function pruneEmptyDizhangZhengbenSections(sections: { title: string; body: string }[]) {
  return sections.filter((sec) => {
    const t = sec.title.trim();
    if (!RX_DIZHANG_WHOLE_BOOK_HEAD.test(t)) return true;
    return sec.body.trim().length > 0;
  });
}

export function parseChineseChapterNumber(raw: string): number {
  let text = String(raw || '').trim();
  if (!text) return NaN;
  if (/[０-９]/.test(text)) {
    text = text.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xff10 + 0x30));
  }
  if (/^\d+$/.test(text)) return Number(text);
  const digitMap: Record<string, number> = {
    零: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  const unitMap: Record<string, number> = {
    十: 10,
    百: 100,
    千: 1000,
    万: 10000,
  };
  let result = 0;
  let current = 0;
  for (const ch of text) {
    if (digitMap[ch] !== undefined) {
      current = digitMap[ch];
      continue;
    }
    const unit = unitMap[ch];
    if (unit) {
      const base = current || 1;
      result += base * unit;
      current = 0;
    }
  }
  result += current;
  return result > 0 ? result : NaN;
}

function isMetaChapterTitleLineForScan(line: string): boolean {
  const s = line.trim();
  if (RX_DIZHANG_WHOLE_BOOK_HEAD.test(s)) return false;
  if (s.includes('整本')) return true;
  if (/^第[0-9]+\s*章\s*[0-9]+\s*[kK千万]?(?:\+\s*新书)?$/.test(s)) return true;
  if (/^第[0-9]+\s*章\s*今日(?:新书|上架|13kTop\d+)/.test(s)) return true;
  return false;
}

/** 长文下「分章12」等由 split 产出的 title → 章序号（阅读页节标题 / 制作入队章号同源） */
export function parseChapterNoFromSectionTitle(title: string): number | null {
  const t = String(title || '').trim();
  if (!t || t === '全文' || t === '篇首 / 元信息') return null;
  const tNorm = normalizeLineAsciiDigits(t);
  const fc = tNorm.match(/^分章(0[1-9]|[1-9]\d{0,3})$/);
  if (fc) {
    const n = Number(fc[1]);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  const bra = t.match(
    /^【\s*第([一二三四五六七八九十百千万零两0-9０-９]+)章[^】]*】/,
  );
  if (bra) {
    const n = parseChineseChapterNumber(bra[1]);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  const core = t.replace(/^[【\s]*/, '').replace(/[\s】]+$/, '').trim();
  const mCore = core.match(/^第([一二三四五六七八九十百千万零两0-9０-９]+)章/);
  if (mCore) {
    const n = parseChineseChapterNumber(mCore[1]);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  const m = t.match(/^第([一二三四五六七八九十百千万零两0-9０-９]+)章/);
  if (m) {
    const n = parseChineseChapterNumber(m[1]);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  return null;
}

/** 与入库「章节侧车 JSON」、调试排查同源：每节对应正文（HTML 经 novelBackendHtmlToDisplayPlain 后切分） */
export interface StoredNovelSection {
  index: number;
  title: string;
  /** 可序数化的章；篇首/全文/未解析标题为 null */
  chapterNo: number | null;
  body: string;
  charCount: number;
}

/**
 * 对原始 txt（可含富文本标签）做与阅读/制作页一致的预处理后，输出各节与章号表。
 * 用于小说库落盘 .txt.chapters.v1.json，不再二次猜测格式。
 */
export function preprocessNovelRawForStorage(raw: string): {
  plainTextLength: number;
  sections: StoredNovelSection[];
  chapterNos: number[];
} {
  const normalized = String(raw || '').replace(/^\uFEFF/, '');
  const plain = novelBackendHtmlToDisplayPlain(normalized);
  const chapterNos = extractChapterNumbersForProduction(normalized);
  if (!plain.trim()) {
    return { plainTextLength: 0, sections: [], chapterNos };
  }
  const split = splitNovelContentByChapters(plain);
  const prepared = split.map((sec) => {
    const chapterNo = parseChapterNoFromSectionTitle(sec.title);
    const rawBody = sec.title === '篇首 / 元信息'
      ? sec.body.trim()
      : stripLeadingFrontMatterFromPlain(sec.body);
    const sanitizedBody = sec.title === '篇首 / 元信息'
      ? rawBody
      : stripLeadingIntroBlockFromPlain(rawBody);
    return {
      title: sec.title,
      chapterNo,
      body: sanitizedBody,
      charCount: Array.from(sanitizedBody).length,
      hadLeadingIntro: sec.title !== '篇首 / 元信息' && hasLeadingIntroBlock(rawBody),
    };
  });
  const sections: StoredNovelSection[] = prepared
    .filter((sec, index, all) => {
      const title = sec.title.trim();
      if (!RX_DIZHANG_WHOLE_BOOK_HEAD.test(title)) return true;
      if (!sec.hadLeadingIntro || sec.chapterNo == null) return true;
      const laterSameChapter = all.slice(index + 1).some((next) => (
        next.chapterNo === sec.chapterNo && next.body.trim().length > 0
      ));
      return !laterSameChapter;
    })
    .map((sec, index) => ({
      index,
      title: sec.title,
      chapterNo: sec.chapterNo,
      body: sec.body,
      charCount: sec.charCount,
    }));
  return { plainTextLength: plain.length, sections, chapterNos };
}

/** 在「全文」或某段内按行找「第N章」行；章后常跟全角/半角冒号、空格或副标题，不能用 (?:\s|$) 截死 */
function scanDiZhangLines(plain: string, into: Set<number>) {
  for (const line of plain.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || isMetaChapterTitleLineForScan(trimmed)) continue;
    const normalized = trimmed.replace(/[【】]/g, '').trim();
    const match = normalized.match(
      /^第([一二三四五六七八九十百千万零两0-9０-９]+)章/,
    );
    if (!match) continue;
    const parsed = parseChineseChapterNumber(match[1]);
    if (Number.isFinite(parsed) && parsed >= 1) into.add(parsed);
  }
}

/**
 * 与阅读详情页可展示的章节**同源**：用于制作页的「可勾选章节」、API list-tasks 前的批次逻辑。
 * 会识别：第N章行、【第N章】、长文下独立行数字分节（分章N）、及全文内行扫第N章。
 */
export function extractChapterNumbersForProduction(rawContent: string): number[] {
  if (!String(rawContent || '').trim()) return [];
  const plain = novelBackendHtmlToDisplayPlain(String(rawContent).replace(/^\uFEFF/, ''));
  if (!plain.trim()) return [];
  const sections = splitNovelContentByChapters(plain);
  const nos = new Set<number>();

  for (const sec of sections) {
    if (sec.title === '篇首 / 元信息') continue;
    if (sec.title === '全文') {
      scanDiZhangLines(sec.body, nos);
      continue;
    }
    const n = parseChapterNoFromSectionTitle(sec.title);
    if (n != null) nos.add(n);
  }
  if (nos.size === 0) {
    scanDiZhangLines(plain, nos);
  }
  // 兜底：行首式失败时（大段无换行、第N章在段中）用全文扫；勿在「单段全文」时提前 return，否则会跳过本段
  if (nos.size === 0) {
    const re = /第([一二三四五六七八九十百千万零两0-9０-９]+)章/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(plain)) !== null) {
      const n = parseChineseChapterNumber(m[1] || '');
      if (Number.isFinite(n) && n >= 1 && n <= 9999) nos.add(n);
    }
  }
  return Array.from(nos).sort((a, b) => a - b);
}
