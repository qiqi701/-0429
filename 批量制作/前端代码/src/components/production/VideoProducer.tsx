import React from 'react';
import { 
  MonitorPlay,
  Plus,
  RotateCcw,
  Calendar,
  X
} from 'lucide-react';
import { motion } from 'motion/react';
import { api, formatAiChapterSplitRequestError, normalizeVideoTaskEnqueueResult } from '../../services/api';
import { BatchVideoTemplate, BatchVideoTemplateConfig, BookSource, Material, ProductionTask } from '../../types';
import {
  NovelContentEditor,
  defaultNovelContentSettings,
  type NovelContentSettings,
} from './NovelContentEditor';
import { getProducerStorageKey } from './producerSessionStorage';
import { buildVideoLayoutFromTemplateConfig, normalizeBatchVideoTemplateConfig } from '../../utils/batchVideoTemplates';
import { clearNovelContentCache, getNovelContentCache, saveNovelContentCache } from '../../utils/novelContentCache';
import { extractChapterNumbersForProduction } from '../../utils/novelChapters';
import {
  effectiveRollingWrapWidthPx,
  NOVEL_VIDEO_ROLLING_SHADOW_OFFSET_X_PX,
  NOVEL_VIDEO_ROLLING_WRAP_SAFETY_PX,
} from '../../utils/rollingTextWrap';

const DEFAULT_PREVIEW_BACKGROUND = '';
const DEFAULT_PREVIEW_LINES = [
  '当前还没有加载到小说正文预览，创建任务后会按已选择的正文文件进入制作流程。',
  '如果你是从小说库或监控页跳转进来的，这里会优先尝试读取对应小说的本地正文预览。',
  '没有正文时也可以先检查书名、书籍 ID 和平台是否填写正确。',
];

/** 章节为 0 时与无正文时共用，避免用户误以为只关 txt 格式 */
const CHAPTER_RECOGNITION_TROUBLESHOOT = [
  '用终端在「前端代码」目录与页面同时开：一个窗口运行 npm run api，另一个运行 npm run dev（Vite 会把 /api 转到本机 8787）。',
  '请从 http://127.0.0.1:3000 等开发地址进入，不要用 file:// 直接打开 dist/index.html，否则 /api 请求会失败。',
  '确认 批量制作/模板制作/素材库/小说库 里已有该书 .txt，且书内 BookID/书名与输入一致；正文可含「第N章」、独立行的 01/02/03 或整行「分章10」等（不按字数限制；全角数字可）。',
  '仍不对时强刷 (Ctrl/Cmd+Shift+R)；若用静态服务器托管 dist，需自行把 /api 反向代理到 127.0.0.1:8787 或同域部署。',
].join('\n');

/** 蓝线与绿线之间的最小间距 */
const MIN_BLUE_GREEN_GAP = 16;
const PRODUCER_PLATFORMS = ['番茄', '七猫', '其他'] as const;

function normalizeProducerPlatform(value: string | null | undefined): string {
  const normalized = String(value || '').trim();
  if (normalized === '番茄' || normalized === '七猫' || normalized === '其他') {
    return normalized;
  }
  if (!normalized) {
    return '番茄';
  }
  if (normalized === '黑岩' || normalized === '凤凰网') {
    return '其他';
  }
  return '其他';
}

function producerPlatformFromBookSource(source: BookSource | string | null | undefined): string {
  if (source === 'Fanqie') return '番茄';
  if (source === 'QiMao') return '七猫';
  return '';
}

function mergeNovelContentSettings(
  partial?: Partial<NovelContentSettings> | null,
): NovelContentSettings {
  return { ...defaultNovelContentSettings, ...partial };
}

type PersistedProducerSettings = {
  novelName?: string;
  novelId?: string;
  platform?: string;
  videoTitle?: string;
  detectedStyleCategory?: string | null;
  detectedRawCategory?: string;
  selectedChapterNos?: number[];
  chapterSelectionScope?: string;
  backgroundMode?: 'random' | 'specific';
  selectedBackgroundId?: string | null;
  selectedTopLayerId?: string | null;
  selectedEndFrameId?: string | null;
  bgmMode?: 'random' | 'specific';
  selectedBgmId?: string | null;
  selectedBatchTemplateId?: string;
  fontSizePx?: number;
  lineSpacingPx?: number;
  /** 段落行高倍率 1 / 1.2 / 1.5 */
  paragraphLineHeight?: number;
  /** 段间距 (em) */
  paragraphGapEm?: number;
  /** 字间距 */
  letterSpacingMode?: 'default' | 'loose';
  /** 每段首行缩进（非整本仅第一行） */
  indentMode?: 'none' | 'firstLine';
  headerHeight?: number;
  footerHeight?: number;
  scrollStart?: number;
  contentWidth?: number;
  scrollSpeed?: number;
  /** 入队 2 章 vs 1 章（与是否从小说库进入一致） */
  maxRenderSource?: 'library' | 'manual';
  startTime?: string;
  /** 富文本：小说内容（与成片正文来源不同；用于备注、导语等，可带格式） */
  novelContentHtml?: string;
  novelContentSettings?: Partial<NovelContentSettings>;
};

type OtherPlatformMaterialPickerKind = 'background' | 'bgm';

function getMaterialCategoryLabel(material: Pick<Material, 'category'>): string {
  return (material.category || '').trim() || '其他';
}

function groupMaterialsByCategory(materials: Material[]): Array<[string, Material[]]> {
  const map = new Map<string, Material[]>();
  for (const material of materials) {
    const category = getMaterialCategoryLabel(material);
    if (!map.has(category)) map.set(category, []);
    map.get(category)!.push(material);
  }
  const entries = Array.from(map.entries());
  entries.sort(([a], [b]) => a.localeCompare(b, 'zh-Hans-CN'));
  for (const [, list] of entries) {
    list.sort((x, y) => x.name.localeCompare(y.name, 'zh-Hans-CN'));
  }
  return entries;
}

function loadProducerSettingsForKey(storageKey: string): PersistedProducerSettings | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const p = JSON.parse(raw) as PersistedProducerSettings;
    return p && typeof p === 'object' ? p : null;
  } catch {
    return null;
  }
}

function saveProducerSettingsToKey(storageKey: string, p: PersistedProducerSettings) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(p));
  } catch {
    /* quota 等 */
  }
}

const CHAPTER_TITLE_RE = /第[一二三四五六七八九十百千万零两0-9]+章[^\n<]{0,40}/g;

function isMetaChapterTitleLine(line: string): boolean {
  const s = line.trim();
  if (s.includes('整本')) return true;
  if (/^第[0-9]+\s*章\s*[0-9]+\s*[kK千万]?(?:\+\s*新书)?$/.test(s)) return true;
  if (/^第[0-9]+\s*章\s*今日(?:新书|上架|13kTop\d+)/.test(s)) return true;
  return false;
}

function htmlToRawLines(text: string): string[] {
  let t = text.replace(/<p[^>]*>/gi, '\n');
  t = t.replace(/<\/p>/gi, '\n');
  t = t.replace(/<[^>]+>/g, '');
  return t
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function isChapterHeading(line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  if (/^第[一二三四五六七八九十百千万零两0-9]+章(?:\s*[^\n]{0,30})?$/.test(s)) return true;
  if (
    /^第[一二三四五六七八九十百千万零两0-9]+\s*章\s+第[一二三四五六七八九十百千万零两0-9]+\s*章$/.test(s)
  ) {
    return true;
  }
  return false;
}

function isNoiseLine(line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  if (/^[-=]{3,}$/.test(s)) return true;
  if (s.includes('整本')) return true;
  return false;
}

function isFrontMatterLine(line: string): boolean {
  const s = line.trim();
  if (s.startsWith('《') && s.endsWith('》')) return true;
  if (
    /^(作者[:：]|字数[:：]|标签[:：]|分类[:：]|上架时间[:：]|下载时间[:：]|导出时间[:：]|章节数[:：]|源[:：]|书籍 ID[:：]|BookID[:：])/.test(s)
  ) {
    return true;
  }
  if (/^[=\-]{8,}$/.test(s)) return true;
  return false;
}

function stripFrontMatter(lines: string[]): string[] {
  const out: string[] = [];
  let started = false;
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    if (!started) {
      if (isFrontMatterLine(s)) continue;
      started = true;
    }
    out.push(s);
  }
  return out;
}

function stripChapterHeadingLines(lines: string[]): string[] {
  const out: string[] = [];
  let skipped = false;
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    if (isNoiseLine(s)) continue;
    if (!skipped && isChapterHeading(s)) {
      skipped = true;
      continue;
    }
    out.push(s);
  }
  return out;
}

function stripChapterLeadingPromoLines(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0) {
    const s = out[0].trim();
    if (!s) {
      out.shift();
      continue;
    }
    if (/^(导语|简介|前言|序言)(?:[:：].*)?$/i.test(s)) {
      const nextHeadingIdx = out.findIndex((line, index) => index > 0 && isChapterHeading(line.trim()));
      if (nextHeadingIdx > 0) {
        out.splice(0, nextHeadingIdx);
        continue;
      }
      out.shift();
      continue;
    }
    if (/^【[^】]+】$/.test(s)) {
      out.shift();
      continue;
    }
    if (/^ps[:：]/i.test(s)) {
      out.shift();
      continue;
    }
    if (/脑子寄存|脑子请扔掉/.test(s) || (/寄存处/.test(s) && /脑子/.test(s))) {
      out.shift();
      continue;
    }
    if (/本人新书发布/.test(s) || (/欢迎新老朋友/.test(s) && /品尝/.test(s))) {
      out.shift();
      continue;
    }
    if (/^懂[？?!！…。\s]*$/.test(s) || s === '懂？' || s === '懂?') {
      out.shift();
      continue;
    }
    break;
  }
  return out;
}

function sliceFromFirstRealChapter(text: string): string {
  const re = new RegExp(CHAPTER_TITLE_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const titleLine = m[0].split('\n')[0];
    if (!isMetaChapterTitleLine(titleLine)) {
      return text.slice(m.index);
    }
  }
  const i = text.indexOf('第1章');
  return i >= 0 ? text.slice(i) : text;
}

function summarizeAiChapterTaskFailure(task: ProductionTask | null | undefined): string {
  if (!task) return 'AI 切章失败，请稍后重试。';
  if (task.failureCode && task.failureCode.trim()) {
    return `AI 切章失败：${task.failureCode.trim()}`;
  }
  const latestLog = Array.isArray(task.logs)
    ? [...task.logs].reverse().find((line) => String(line || '').trim())
    : '';
  if (latestLog) {
    return `AI 切章失败：${String(latestLog).trim()}`;
  }
  return 'AI 切章失败，请查看任务列表或 API 日志。';
}

function describeAiChapterTaskProgress(task: ProductionTask | null | undefined): string {
  const lines = Array.isArray(task?.logs)
    ? [...task.logs]
        .flatMap((entry) => String(entry || '').split('\n'))
        .map((line) => line.trim())
        .filter(Boolean)
    : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] || '';
    const chunkStart = line.match(/🔍\s*第\s*(\d+)\/(\d+)\s*块/);
    if (chunkStart) {
      return `AI 切章执行中：正在处理第 ${chunkStart[1]}/${chunkStart[2]} 块。完成后会自动刷新章节选项。`;
    }
    const chunkDone = line.match(/✅\s*第\s*(\d+)\/(\d+)\s*块完成/);
    if (chunkDone) {
      return `AI 切章执行中：已完成第 ${chunkDone[1]}/${chunkDone[2]} 块，正在继续下一块。`;
    }
    const chunkCount = line.match(/📦\s*分块：(\d+)/);
    if (chunkCount) {
      return `AI 切章执行中：正文已拆成 ${chunkCount[1]} 块，准备逐块处理。`;
    }
    if (line.includes('🧩 已完成所有分块')) {
      return 'AI 切章执行中：分块处理已完成，正在合并结果。';
    }
    if (line.includes('🧼 合并完成')) {
      return 'AI 切章执行中：分块结果已合并，正在整理章节格式。';
    }
    if (line.includes('🧪 开始硬校验')) {
      return 'AI 切章执行中：分块已完成，正在做章节硬校验。';
    }
  }
  return 'AI 切章执行中。完成后会自动刷新章节选项。';
}

/** 与模板制作 utils_text 预处理对齐：仅正文，无书名/章标题/引导行 */
function preprocessNovelBodyForPreview(content: string): string[] {
  const chunk = sliceFromFirstRealChapter(content);
  let lines = htmlToRawLines(chunk);
  lines = stripFrontMatter(lines);
  lines = stripChapterHeadingLines(lines);
  lines = stripChapterLeadingPromoLines(lines);
  return lines
    .filter((line) => line.length > 2)
    .filter((line) => !isChapterHeading(line))
    .slice(0, 12);
}

/** 富文本无可见字时视为空，不覆盖中间预览（仍用小说库拉取的正文） */
function isNovelContentHtmlVisuallyEmpty(html: string): boolean {
  const t = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length === 0;
}

/** 用户正在输入短句/单字时，完整预处理后可能无行，用轻量抽行避免预览空白 */
function lightPreviewLinesFromHtml(html: string): string[] {
  const plain = html.replace(/<br\s*\/?>/gi, '\n');
  return htmlToRawLines(plain)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 12);
}

function normalizeLookupText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s《》"'“”‘’，。！？、：:；;（）()\[\]【】\-_.]/g, '');
}

function normalizeChapterNos(values: unknown): number[] {
  if (!Array.isArray(values)) return [];
  return Array.from(
    new Set(
      values
        .map((value) => Math.floor(Number(value)))
        .filter((value) => Number.isFinite(value) && value >= 1),
    ),
  ).sort((a, b) => a - b);
}

function isLikelyBgmMaterial(material: Material): boolean {
  const rawType = String((material as { type?: unknown }).type || '').trim();
  if (rawType === 'BGM') return true;
  const filePath = String((material as { file?: unknown }).file || '');
  if (filePath.includes('/背景音乐/')) return true;
  const url = String(material.url || '');
  return /\.(mp3|wav|m4a|aac|flac)(?:$|[?#])/i.test(url);
}

export default function VideoProducer({
  instanceId = 'production',
  sessionMode = 'default',
  initialData,
  onGoToVideoLibrary,
  onNewBlankPage,
  onCloneToNewPage,
}: {
  instanceId?: string;
  sessionMode?: 'default' | 'blank';
  /** fromLibrary 为真表示从小说库「去制作」进入：默认入队 2 个成片子任务；否则为 1（适合自填/单章流） */
  initialData?: {
    bookName: string;
    bookId: string;
    platform: string;
    fromLibrary?: boolean;
    styleCategory?: string;
    rawCategoryText?: string;
    /** 小说库详情等入口带入的已选章节，首次解析出可制作列表后应用一次 */
    selectedChapterNos?: number[];
  };
  onGoToVideoLibrary?: () => void;
  /** 在顶部栏打开新的空白制作标签页 */
  onNewBlankPage?: () => void;
  /** 将已序列化的会话 JSON 写入新标签（由 App 建 storage key） */
  onCloneToNewPage?: (savedJson: string) => void;
}) {
  const storageKey = getProducerStorageKey(instanceId);
  const [novelName, setNovelName] = React.useState(
    () => (sessionMode === 'blank' || normalizeProducerPlatform(initialData?.platform) === '其他' ? '' : (initialData?.bookName || '')),
  );
  const [novelId, setNovelId] = React.useState(
    () => (sessionMode === 'blank' || normalizeProducerPlatform(initialData?.platform) === '其他' ? '' : (initialData?.bookId || '')),
  );
  const [platform, setPlatform] = React.useState(() => (
    sessionMode === 'blank' ? '番茄' : normalizeProducerPlatform(initialData?.platform)
  ));
  const [videoTitle, setVideoTitle] = React.useState(
    () => (sessionMode === 'blank' || normalizeProducerPlatform(initialData?.platform) === '其他' ? '' : (initialData?.bookName || '')),
  );
  const [maxRenderSource, setMaxRenderSource] = React.useState<'library' | 'manual'>(() => {
    if (sessionMode === 'blank') return 'manual';
    return initialData?.fromLibrary ? 'library' : 'manual';
  });
  const [materials, setMaterials] = React.useState<Material[]>([]);
  const [materialsError, setMaterialsError] = React.useState<string | null>(null);
  const [detectedStyleCategory, setDetectedStyleCategory] = React.useState<string | null>(
    () => initialData?.styleCategory || null,
  );
  const [detectedRawCategory, setDetectedRawCategory] = React.useState(() => initialData?.rawCategoryText || '');
  /** 从小说库 API 拉取的正文经预处理后，用于中间滚屏；右侧正文有字时由下方 useMemo 覆盖为同步预览 */
  const [fetchedPreviewLines, setFetchedPreviewLines] = React.useState<string[]>(DEFAULT_PREVIEW_LINES);

  React.useEffect(() => {
    if (initialData) {
      const nextPlatform = normalizeProducerPlatform(initialData.platform);
      const shouldClearBookFields = nextPlatform === '其他';
      setNovelName(shouldClearBookFields ? '' : initialData.bookName);
      setNovelId(shouldClearBookFields ? '' : initialData.bookId);
      setPlatform(nextPlatform);
      setVideoTitle(shouldClearBookFields ? '' : initialData.bookName);
      setMaxRenderSource(initialData.fromLibrary ? 'library' : 'manual');
      setDetectedStyleCategory(initialData.styleCategory || null);
      setDetectedRawCategory(initialData.rawCategoryText || '');
      if (String(initialData.bookId) !== lastSeededForBookIdRef.current) {
        lastChapterSeedKeyRef.current = '';
        lastSeededForBookIdRef.current = String(initialData.bookId || '');
      }
    } else {
      lastSeededForBookIdRef.current = '';
      lastChapterSeedKeyRef.current = '';
    }
  }, [initialData]);

  const pickChapterNos = React.useCallback(
    (chapterNos: number[], prev: number[], scopeAtRun: string, scopeKey: string) => {
      const want = initialData?.selectedChapterNos;
      const seedKey =
        initialData && Array.isArray(want) && want.length > 0
          ? `${String(initialData.bookId || '')}::${normalizeChapterNos(want).join(',')}`
          : '';
      if (seedKey && lastChapterSeedKeyRef.current !== seedKey) {
        const picked = normalizeChapterNos(want).filter((no) => chapterNos.includes(no));
        if (picked.length > 0) {
          lastChapterSeedKeyRef.current = seedKey;
          return picked;
        }
      }
      const kept = normalizeChapterNos(prev).filter((no) => chapterNos.includes(no));
      if (scopeAtRun === scopeKey && kept.length > 0) {
        return kept;
      }
      return chapterNos.slice(0, Math.min(2, chapterNos.length));
    },
    [initialData],
  );

  const [startTime, setStartTime] = React.useState('立即生成');
  const [taskMessage, setTaskMessage] = React.useState<string | null>(null);
  const [templateMessage, setTemplateMessage] = React.useState<string | null>(null);
  const [availableChapterNos, setAvailableChapterNos] = React.useState<number[]>([]);
  const [selectedChapterNos, setSelectedChapterNos] = React.useState<number[]>([]);
  const [chapterSelectionScope, setChapterSelectionScope] = React.useState('');
  const [chapterOptionsMessage, setChapterOptionsMessage] = React.useState<string | null>(null);
  const [isLoadingChapterNos, setIsLoadingChapterNos] = React.useState(false);
  const lastSeededForBookIdRef = React.useRef<string>('');
  const lastChapterSeedKeyRef = React.useRef<string>('');
  /** 递增以强制重新拉取 /api/novels/.../content（例如 AI 切章后覆盖 txt） */
  const [novelContentRefreshKey, setNovelContentRefreshKey] = React.useState(0);
  const [aiChapterSplitBusy, setAiChapterSplitBusy] = React.useState(false);
  const [aiChapterSplitMessage, setAiChapterSplitMessage] = React.useState<string | null>(null);
  const [aiChapterTaskId, setAiChapterTaskId] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [isSavingBatchTemplate, setIsSavingBatchTemplate] = React.useState(false);
  const [batchTemplates, setBatchTemplates] = React.useState<BatchVideoTemplate[]>([]);
  const [batchTemplatesError, setBatchTemplatesError] = React.useState<string | null>(null);
  const [selectedBatchTemplateId, setSelectedBatchTemplateId] = React.useState('');
  const [isTemplateModalOpen, setIsTemplateModalOpen] = React.useState(false);
  const [batchTemplateName, setBatchTemplateName] = React.useState('');
  const [backgroundMode, setBackgroundMode] = React.useState<'random' | 'specific'>('random');
  const [selectedBackgroundId, setSelectedBackgroundId] = React.useState<string | null | undefined>(undefined);
  /** undefined=随机分配，null=不使用，string=指定素材 */
  const [selectedTopLayerId, setSelectedTopLayerId] = React.useState<string | null | undefined>(undefined);
  const [selectedEndFrameId, setSelectedEndFrameId] = React.useState<string | null | undefined>(undefined);
  const [bgmMode, setBgmMode] = React.useState<'random' | 'specific'>('random');
  const [selectedBgmId, setSelectedBgmId] = React.useState<string | null | undefined>(undefined);
  const [otherPlatformBackgroundCategory, setOtherPlatformBackgroundCategory] = React.useState('');
  const [otherPlatformBgmCategory, setOtherPlatformBgmCategory] = React.useState('');
  const [otherPlatformMaterialPicker, setOtherPlatformMaterialPicker] = React.useState<OtherPlatformMaterialPickerKind | null>(null);
  const [fontSizePx, setFontSizePx] = React.useState(30);
  const [lineSpacingPx, setLineSpacingPx] = React.useState(10);
  const [paragraphLineHeight, setParagraphLineHeight] = React.useState(1.2);
  const [paragraphGapEm, setParagraphGapEm] = React.useState(0.5);
  const [letterSpacingMode, setLetterSpacingMode] = React.useState<'default' | 'loose'>('default');
  const [indentMode, setIndentMode] = React.useState<'none' | 'firstLine'>('none');

  // Interactive Parameters
  /** 蓝线 Y：正文可视区上沿（从下往上滚的最高处，线外不显示正文）→ 后端 textTop */
  const [headerHeight, setHeaderHeight] = React.useState(320);
  const [footerHeight, setFooterHeight] = React.useState(52);
  /** 绿线 Y：首句在画面上的起始位置 → 后端 firstLineY */
  const [scrollStart, setScrollStart] = React.useState(533);
  const [contentWidth, setContentWidth] = React.useState(320); // out of 720
  const [scrollSpeed, setScrollSpeed] = React.useState(125);
  const [novelContentHtml, setNovelContentHtml] = React.useState(
    () => (sessionMode === 'blank' ? '' : (loadProducerSettingsForKey(storageKey)?.novelContentHtml ?? '')),
  );
  const [novelContentSettings, setNovelContentSettings] = React.useState<NovelContentSettings>(() =>
    sessionMode === 'blank'
      ? { ...defaultNovelContentSettings }
      : mergeNovelContentSettings(loadProducerSettingsForKey(storageKey)?.novelContentSettings),
  );
  const hasManualNovelContent = React.useMemo(
    () => !isNovelContentHtmlVisuallyEmpty(novelContentHtml),
    [novelContentHtml],
  );
  const manualChapterNos = React.useMemo(
    () => (hasManualNovelContent ? extractChapterNumbersForProduction(novelContentHtml) : []),
    [hasManualNovelContent, novelContentHtml],
  );
  const isOtherPlatform = platform === '其他';
  const bypassStoryMaterialCategoryScope = isOtherPlatform;
  const handlePlatformChange = React.useCallback((nextPlatform: string) => {
    if (nextPlatform === platform) return;
    setPlatform(nextPlatform);
    if (nextPlatform === '其他') {
      setNovelName('');
      setNovelId('');
      setVideoTitle('');
      setAvailableChapterNos([]);
      setSelectedChapterNos([]);
      setChapterSelectionScope('manual-other-platform');
      lastSeededForBookIdRef.current = '';
      lastChapterSeedKeyRef.current = '';
    }
  }, [platform]);

  // Constants for coordinate mapping
  const CANVAS_WIDTH = 720;
  const CANVAS_HEIGHT = 1280;
  
  // Scale factor for display
  const previewRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(0.4);
  const [guideDrag, setGuideDrag] = React.useState<null | 'header' | 'scroll' | 'footer'>(null);

  /** 绿线以下、红线以上的最小可视滚屏高度（逻辑像素） */
  const MIN_SCROLL_BAND = 120;

  const canvasYFromClient = React.useCallback((clientY: number) => {
    const el = previewRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return Math.round((clientY - rect.top) / scale);
  }, [scale]);

  React.useEffect(() => {
    if (!guideDrag) return;
    const onMove = (e: PointerEvent) => {
      const y = Math.max(0, Math.min(CANVAS_HEIGHT, canvasYFromClient(e.clientY)));
      if (guideDrag === 'header') {
        setHeaderHeight(Math.max(0, Math.min(y, scrollStart - MIN_BLUE_GREEN_GAP)));
      } else if (guideDrag === 'scroll') {
        const lo = headerHeight + MIN_BLUE_GREEN_GAP;
        const hi = CANVAS_HEIGHT - footerHeight - MIN_SCROLL_BAND;
        setScrollStart(Math.max(lo, Math.min(y, hi)));
      } else if (guideDrag === 'footer') {
        const nf = CANVAS_HEIGHT - y;
        const maxF = CANVAS_HEIGHT - scrollStart - MIN_SCROLL_BAND;
        setFooterHeight(Math.max(32, Math.min(nf, maxF)));
      }
    };
    const onUp = () => setGuideDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [guideDrag, canvasYFromClient, headerHeight, scrollStart, footerHeight]);

  /** 右侧滑块改动后保持蓝 / 绿 / 红可共存 */
  React.useEffect(() => {
    setScrollStart((s) => {
      const lo = headerHeight + MIN_BLUE_GREEN_GAP;
      const hi = CANVAS_HEIGHT - footerHeight - MIN_SCROLL_BAND;
      if (hi < lo) return lo;
      return Math.max(lo, Math.min(s, hi));
    });
  }, [headerHeight, footerHeight]);

  React.useEffect(() => {
    const maxF = CANVAS_HEIGHT - scrollStart - MIN_SCROLL_BAND;
    if (footerHeight > maxF) setFooterHeight(Math.max(32, maxF));
  }, [scrollStart]);

  const skipFirstPersist = React.useRef(true);

  React.useLayoutEffect(() => {
    if (sessionMode === 'blank') return;
    const s = loadProducerSettingsForKey(storageKey);
    if (!s) return;
    const skipBookRestore = Boolean(initialData);
    if (!skipBookRestore) {
      const restoredPlatform = typeof s.platform === 'string' ? normalizeProducerPlatform(s.platform) : platform;
      const shouldClearBookFields = restoredPlatform === '其他';
      if (typeof s.platform === 'string') setPlatform(restoredPlatform);
      setNovelName(shouldClearBookFields ? '' : (typeof s.novelName === 'string' ? s.novelName : ''));
      setNovelId(shouldClearBookFields ? '' : (typeof s.novelId === 'string' ? s.novelId : ''));
      setVideoTitle(shouldClearBookFields ? '' : (typeof s.videoTitle === 'string' ? s.videoTitle : ''));
      if (typeof s.detectedRawCategory === 'string') setDetectedRawCategory(s.detectedRawCategory);
      if ('detectedStyleCategory' in s) setDetectedStyleCategory(s.detectedStyleCategory ?? null);
      if (typeof s.chapterSelectionScope === 'string') setChapterSelectionScope(s.chapterSelectionScope);
      if ('selectedChapterNos' in s) setSelectedChapterNos(normalizeChapterNos(s.selectedChapterNos));
    }
    if (!initialData) {
      if (s.maxRenderSource === 'library' || s.maxRenderSource === 'manual') {
        setMaxRenderSource(s.maxRenderSource);
      }
    }
    if (s.backgroundMode === 'random' || s.backgroundMode === 'specific') setBackgroundMode(s.backgroundMode);
    if ('selectedBackgroundId' in s) {
      setSelectedBackgroundId(
        s.selectedBackgroundId === undefined ? undefined : s.selectedBackgroundId,
      );
    }
    if ('selectedTopLayerId' in s) setSelectedTopLayerId(s.selectedTopLayerId ?? null);
    if ('selectedEndFrameId' in s) setSelectedEndFrameId(s.selectedEndFrameId ?? null);
    if (s.bgmMode === 'random' || s.bgmMode === 'specific') setBgmMode(s.bgmMode);
    if ('selectedBgmId' in s) {
      setSelectedBgmId(s.selectedBgmId === undefined ? undefined : s.selectedBgmId);
    }
    if (typeof s.selectedBatchTemplateId === 'string') setSelectedBatchTemplateId(s.selectedBatchTemplateId);
    if (typeof s.fontSizePx === 'number' && s.fontSizePx >= 8) setFontSizePx(s.fontSizePx);
    if (typeof s.lineSpacingPx === 'number' && s.lineSpacingPx >= 0) setLineSpacingPx(s.lineSpacingPx);
    if (typeof s.paragraphLineHeight === 'number' && [1, 1.2, 1.5].includes(s.paragraphLineHeight)) {
      setParagraphLineHeight(s.paragraphLineHeight);
    }
    if (typeof s.paragraphGapEm === 'number' && (s.paragraphGapEm === 0.5 || s.paragraphGapEm === 1)) {
      setParagraphGapEm(s.paragraphGapEm);
    }
    if (s.letterSpacingMode === 'default' || s.letterSpacingMode === 'loose') {
      setLetterSpacingMode(s.letterSpacingMode);
    }
    if (s.indentMode === 'none' || s.indentMode === 'firstLine') {
      setIndentMode(s.indentMode);
    }
    if (typeof s.headerHeight === 'number' && s.headerHeight >= 0 && s.headerHeight <= CANVAS_HEIGHT) {
      setHeaderHeight(s.headerHeight);
    }
    if (typeof s.footerHeight === 'number' && s.footerHeight >= 32 && s.footerHeight <= CANVAS_HEIGHT) {
      setFooterHeight(s.footerHeight);
    }
    if (typeof s.scrollStart === 'number' && s.scrollStart >= 0 && s.scrollStart <= CANVAS_HEIGHT) {
      setScrollStart(s.scrollStart);
    }
    if (typeof s.contentWidth === 'number' && s.contentWidth >= 100 && s.contentWidth <= 720) {
      setContentWidth(s.contentWidth);
    }
    if (typeof s.scrollSpeed === 'number' && s.scrollSpeed > 0) setScrollSpeed(s.scrollSpeed);
    if (typeof s.startTime === 'string' && s.startTime) setStartTime(s.startTime);
    // 小说富文本：在 useState 懒读 localStorage 中已恢复，勿在此再回灌 state，避免与子编辑器形成同步循环
  }, [initialData, sessionMode, storageKey]);

  React.useEffect(() => {
    if (skipFirstPersist.current) {
      skipFirstPersist.current = false;
      return;
    }
    saveProducerSettingsToKey(storageKey, {
      novelName,
      novelId,
      platform,
      videoTitle,
      detectedStyleCategory,
      detectedRawCategory,
      selectedChapterNos,
      chapterSelectionScope,
      backgroundMode,
      selectedBackgroundId: selectedBackgroundId === undefined ? undefined : selectedBackgroundId,
      selectedTopLayerId,
      selectedEndFrameId,
      bgmMode,
      selectedBgmId: selectedBgmId === undefined ? undefined : selectedBgmId,
      selectedBatchTemplateId,
      fontSizePx,
      lineSpacingPx,
      paragraphLineHeight,
      paragraphGapEm,
      letterSpacingMode,
      indentMode,
      headerHeight,
      footerHeight,
      scrollStart,
      contentWidth,
      scrollSpeed,
      maxRenderSource,
      startTime,
      novelContentHtml,
      novelContentSettings,
    });
  }, [
    storageKey,
    novelName,
    novelId,
    platform,
    videoTitle,
    detectedStyleCategory,
    detectedRawCategory,
    selectedChapterNos,
    chapterSelectionScope,
    backgroundMode,
    selectedBackgroundId,
    selectedTopLayerId,
    selectedEndFrameId,
    bgmMode,
    selectedBgmId,
    selectedBatchTemplateId,
    fontSizePx,
    lineSpacingPx,
    paragraphLineHeight,
    paragraphGapEm,
    letterSpacingMode,
    indentMode,
    headerHeight,
    footerHeight,
    scrollStart,
    contentWidth,
    scrollSpeed,
    maxRenderSource,
    startTime,
    novelContentHtml,
    novelContentSettings,
  ]);

  const layoutSliderItems = React.useMemo(() => {
    const scrollHi = CANVAS_HEIGHT - footerHeight - MIN_SCROLL_BAND;
    const scrollLo = headerHeight + MIN_BLUE_GREEN_GAP;
    return [
      {
        key: 'h',
        label: '蓝线 · 正文顶裁（线外不显示）',
        val: headerHeight,
        setter: setHeaderHeight,
        min: 0,
        max: Math.max(0, Math.min(640, scrollStart - MIN_BLUE_GREEN_GAP)),
      },
      {
        key: 's',
        label: '绿线 · 首句起始位置 (Y)',
        val: scrollStart,
        setter: setScrollStart,
        min: scrollLo,
        max: Math.max(scrollLo + 1, scrollHi),
      },
      {
        key: 'f',
        label: '红线 · 底部预留高度',
        val: footerHeight,
        setter: setFooterHeight,
        min: 32,
        max: Math.max(32, CANVAS_HEIGHT - scrollStart - MIN_SCROLL_BAND),
      },
    ];
  }, [headerHeight, footerHeight, scrollStart]);

  /** 与 Python `auto_fit_px` 的 wrap_w 一致（列宽 contentWidth = --rolling-width） */
  const rollingWrapWidthPx = React.useMemo(
    () => effectiveRollingWrapWidthPx(contentWidth),
    [contentWidth],
  );

  React.useEffect(() => {
    const updateScale = () => {
      if (previewRef.current) {
        const parent = previewRef.current.parentElement;
        if (parent) {
          const availableHeight = parent.clientHeight - 100;
          const availableWidth = parent.clientWidth - 40;
          const scaleH = availableHeight / CANVAS_HEIGHT;
          const scaleW = availableWidth / CANVAS_WIDTH;
          setScale(Math.min(scaleH, scaleW, 0.45)); // Cap at 0.45 for safety
        }
      }
    };
    updateScale();
    window.addEventListener('resize', updateScale);
    return () => window.removeEventListener('resize', updateScale);
  }, []);

  React.useEffect(() => {
    if (!aiChapterTaskId) return;

    let isCancelled = false;
    const syncTask = async () => {
      try {
        const tasks = await api.getRuntimeTasks({ ids: [aiChapterTaskId] });
        if (isCancelled) return;
        const task = tasks.find((item) => item.id === aiChapterTaskId);
        if (!task) return;

        if (task.status === 'Pending') {
          setAiChapterSplitBusy(true);
          setAiChapterSplitMessage('AI 切章已排队，等待执行。可以先继续编辑当前页。');
          return;
        }

        if (task.status === 'Rendering') {
          setAiChapterSplitBusy(true);
          setAiChapterSplitMessage(describeAiChapterTaskProgress(task));
          return;
        }

        if (task.status === 'Completed') {
          clearNovelContentCache({ bookId: novelId.trim(), title: novelName.trim() });
          setNovelContentRefreshKey((k) => k + 1);
          setAiChapterSplitBusy(false);
          setAiChapterTaskId(null);
          setAiChapterSplitMessage('AI 切章已完成，章节选项与正文预览正在自动刷新。');
          return;
        }

        if (task.status === 'Failed') {
          setAiChapterSplitBusy(false);
          setAiChapterTaskId(null);
          setAiChapterSplitMessage(summarizeAiChapterTaskFailure(task));
        }
      } catch (error) {
        if (isCancelled) return;
        setAiChapterSplitBusy(false);
        setAiChapterTaskId(null);
        setAiChapterSplitMessage(error instanceof Error ? error.message : 'AI 切章进度同步失败');
      }
    };

    void syncTask();
    const timer = window.setInterval(() => {
      void syncTask();
    }, 3000);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [aiChapterTaskId, novelId, novelName]);

  React.useEffect(() => {
    let isCancelled = false;

    const loadMaterials = async () => {
      try {
        const data = await api.getMaterials();
        if (isCancelled) return;
        setMaterials(data);
        setMaterialsError(null);
      } catch (err) {
        if (isCancelled) return;
        setMaterials([]);
        setMaterialsError(err instanceof Error ? err.message : '素材库读取失败');
      }
    };

    loadMaterials();
    return () => {
      isCancelled = true;
    };
  }, []);

  React.useEffect(() => {
    let isCancelled = false;
    const loadBatchTemplates = async () => {
      try {
        const data = await api.getBatchVideoTemplates();
        if (isCancelled) return;
        setBatchTemplates(data);
        setBatchTemplatesError(null);
      } catch (err) {
        if (isCancelled) return;
        setBatchTemplates([]);
        setBatchTemplatesError(err instanceof Error ? err.message : '批量模板读取失败');
      }
    };

    loadBatchTemplates();
    return () => {
      isCancelled = true;
    };
  }, []);

  React.useEffect(() => {
    const trimmedName = novelName.trim();
    const trimmedId = novelId.trim();
    const fallbackStyleCategory = initialData?.styleCategory || null;
    const fallbackRawCategory = initialData?.rawCategoryText || '';
    if (isOtherPlatform) {
      if (!hasManualNovelContent) {
        setFetchedPreviewLines(DEFAULT_PREVIEW_LINES);
      }
      setDetectedStyleCategory(fallbackStyleCategory);
      setDetectedRawCategory(fallbackRawCategory);
      setAvailableChapterNos([]);
      setSelectedChapterNos([]);
      setChapterSelectionScope('manual-other-platform');
      setChapterOptionsMessage(
        hasManualNovelContent
          ? '其他平台模式已启用：无需选择制作章节，提交时会优先使用右侧粘贴正文，自动归档到“其他平台/手动粘贴”后制作。'
          : '其他平台模式不需要选择章节。请在右侧粘贴正文；书籍 ID 可以留空，也可以按需修改或清空。',
      );
      setIsLoadingChapterNos(false);
      return;
    }
    if (!trimmedId && !trimmedName) {
      if (!hasManualNovelContent) {
        setFetchedPreviewLines(DEFAULT_PREVIEW_LINES);
      }
      setDetectedStyleCategory(fallbackStyleCategory);
      setDetectedRawCategory(fallbackRawCategory);
      if (manualChapterNos.length > 0) {
        const scopeKey = 'manual-content';
        setAvailableChapterNos(manualChapterNos);
        setSelectedChapterNos((prev) => pickChapterNos(manualChapterNos, prev, chapterSelectionScope, scopeKey));
        setChapterSelectionScope(scopeKey);
        setChapterOptionsMessage('已根据右侧粘贴的正文识别章节。提交任务时会先自动归档到小说库，再按所选章节进入视频队列。');
      } else {
        setAvailableChapterNos([]);
        setSelectedChapterNos([]);
        setChapterSelectionScope('');
        setChapterOptionsMessage(
          hasManualNovelContent
            ? '已检测到右侧正文。若正文里包含章节标题，稍后会在这里列出；提交任务时会先自动归档到小说库。'
            : '请填写「小说名称」和「IAP 书籍 ID」后，会在此区域列出可勾选的章节。',
        );
      }
      setIsLoadingChapterNos(false);
      return;
    }

    /**
     * 本 effect 的闭包内比较用；切勿把 `chapterSelectionScope` 放入依赖数组——否则「先读 sessionStorage 设 scope」
     * 会立即再次触发本 effect，clearTimeout(300) 会取消去拉 /api/novels/.../content 的定时器，导致永远拿不到章节。
     */
    const scopeAtRun = chapterSelectionScope;

    const cached = getNovelContentCache({ bookId: trimmedId, title: trimmedName });
    let isCancelled = false;
    const timer = window.setTimeout(async () => {
      setIsLoadingChapterNos(true);
      type NovelMetaResult = {
        title?: string;
        sourceBookId?: string;
        source?: BookSource;
        platform?: string;
        styleCategory?: string | null;
        categoryText?: string;
      };
      const syncNovelMeta = (result: NovelMetaResult) => {
        const nextTitle = String(result.title || '').trim();
        if (nextTitle && matchesExpectedTitle(nextTitle)) {
          if (nextTitle !== trimmedName) {
            setNovelName(nextTitle);
          }
          if (!videoTitle.trim()) {
            setVideoTitle(nextTitle);
          }
        }
        if (result.sourceBookId && result.sourceBookId !== trimmedId) {
          setNovelId(result.sourceBookId);
        }
        if (Object.prototype.hasOwnProperty.call(result, 'styleCategory')) {
          setDetectedStyleCategory(result.styleCategory || null);
        }
        if (Object.prototype.hasOwnProperty.call(result, 'categoryText')) {
          setDetectedRawCategory(String(result.categoryText || '').trim());
        }
        const platformFromSource = producerPlatformFromBookSource(result.source);
        const platformFromResult = normalizeProducerPlatform(result.platform);
        const nextPlatform =
          platformFromSource ||
          (result.platform && platformFromResult !== '其他' ? platformFromResult : '');
        if (nextPlatform && nextPlatform !== platform) {
          setPlatform(nextPlatform);
        }
      };
      const tryApplyNovelMeta = async () => {
        if (!trimmedId) return false;
        try {
          const meta = await api.getNovelMeta(trimmedId);
          if (isCancelled) return false;
          syncNovelMeta(meta);
          return true;
        } catch {
          return false;
        }
      };
      const applyResult = (
        result: { content: string } & NovelMetaResult,
        options?: { syncNovelMeta?: boolean },
      ) => {
        const nextLines = preprocessNovelBodyForPreview(result.content);
        setFetchedPreviewLines(nextLines.length > 0 ? nextLines : DEFAULT_PREVIEW_LINES);
        setDetectedStyleCategory(result.styleCategory || null);
        setDetectedRawCategory(String(result.categoryText || '').trim());
        const withMeta = result as { chapterNos?: number[]; content?: string };
        const chapterNos =
          Array.isArray(withMeta.chapterNos) && withMeta.chapterNos.length > 0
            ? withMeta.chapterNos
            : extractChapterNumbersForProduction(String(withMeta.content || ''));
        const scopeKey = `${platform}|${String(result.sourceBookId || trimmedId || '').trim()}|${String(result.title || trimmedName || '').trim()}`;
        setAvailableChapterNos(chapterNos);
        setSelectedChapterNos((prev) => pickChapterNos(chapterNos, prev, scopeAtRun, scopeKey));
        setChapterSelectionScope(scopeKey);
        if (chapterNos.length > 0) {
          const defaultNos = chapterNos.slice(0, Math.min(2, chapterNos.length));
          setChapterOptionsMessage(
            `默认勾选 ${defaultNos.map((no) => `第${String(no).padStart(2, '0')}章`).join('、')}；多勾几章，就会多生产几章。`,
          );
        } else {
          const rMeta = result as { fullLength?: number; content?: string };
          const fromContent = String(rMeta.content || '').length;
          const flRaw = rMeta.fullLength;
          const displayLen = Math.max(
            typeof flRaw === 'number' && flRaw >= 0 ? flRaw : 0,
            fromContent,
          );
          setChapterOptionsMessage(
            displayLen > 0
              ? `已在约 ${displayLen.toLocaleString('zh-CN')} 字内扫描，未识别到章节。\n\n${CHAPTER_RECOGNITION_TROUBLESHOOT}`
              : `未从接口读到任何正文（多为 /api 未连上，请求被浏览器拦截或返回非 200）。\n\n${CHAPTER_RECOGNITION_TROUBLESHOOT}`,
          );
        }
        setIsLoadingChapterNos(false);
        if (options?.syncNovelMeta) {
          syncNovelMeta(result);
        }
      };
      const matchesExpectedTitle = (resultTitle?: string) => {
        if (!trimmedName) return true;
        const expected = normalizeLookupText(trimmedName);
        const actual = normalizeLookupText(String(resultTitle || ''));
        if (!expected || !actual) return true;
        return actual === expected || actual.includes(expected) || expected.includes(actual);
      };
      try {
        let result:
          | {
              content: string;
              file: string;
	              title?: string;
	              sourceBookId?: string;
	              source?: BookSource;
	              platform?: string;
	              styleCategory?: string | null;
	              categoryText?: string;
	            }
          | null = null;

        if (trimmedId) {
          try {
            const byId = await api.getNovelContent(trimmedId, { contentSource: 'original' });
            if (isCancelled) return;
            if (trimmedName && !matchesExpectedTitle(byId.title)) {
              try {
                const byName = await api.getNovelContent(trimmedName, { contentSource: 'original' });
                if (isCancelled) return;
                result = byName;
              } catch {
                result = byId;
              }
            } else {
              result = byId;
            }
          } catch (idError) {
            if (!trimmedName) throw idError;
            const byName = await api.getNovelContent(trimmedName, { contentSource: 'original' });
            if (isCancelled) return;
            result = byName;
          }
        } else if (trimmedName) {
          result = await api.getNovelContent(trimmedName, { contentSource: 'original' });
          if (isCancelled) return;
        }

        if (!result || isCancelled) return;
        const r = result as {
          content: string;
          chapterNos?: number[];
          fullLength?: number;
          contentTruncated?: boolean;
        };
        const persistNos =
          Array.isArray(r.chapterNos) && r.chapterNos.length > 0
            ? r.chapterNos
            : extractChapterNumbersForProduction(r.content);
        saveNovelContentCache(
          { ...result, chapterNos: persistNos, fullLength: r.fullLength, contentTruncated: r.contentTruncated },
          trimmedId || trimmedName,
        );
	        applyResult(result, { syncNovelMeta: true });
      } catch {
        if (isCancelled) return;
        const rescue = getNovelContentCache({ bookId: trimmedId, title: trimmedName });
        if (rescue) {
          const withR = rescue as { chapterNos?: number[]; content?: string };
          const rNos =
            Array.isArray(withR.chapterNos) && withR.chapterNos.length > 0
              ? withR.chapterNos
              : extractChapterNumbersForProduction(String(withR.content || ''));
          if (rNos.length > 0) {
            const sk = `${platform}|${String(rescue.sourceBookId || trimmedId || '').trim()}|${String(rescue.title || trimmedName || '').trim()}`;
            const rescueLines = preprocessNovelBodyForPreview(String(rescue.content || ''));
            setFetchedPreviewLines(rescueLines.length > 0 ? rescueLines : DEFAULT_PREVIEW_LINES);
            setDetectedStyleCategory(rescue.styleCategory || fallbackStyleCategory);
            setDetectedRawCategory(String(rescue.categoryText || fallbackRawCategory || '').trim());
            setAvailableChapterNos(rNos);
            setSelectedChapterNos((prev) => pickChapterNos(rNos, prev, scopeAtRun, sk));
            setChapterSelectionScope(sk);
            setChapterOptionsMessage('网络请求失败，已回退为本地缓存中的可制作章节。');
            setIsLoadingChapterNos(false);
            return;
          }
        }
        const metaApplied = await tryApplyNovelMeta();
        if (manualChapterNos.length > 0) {
          const scopeKey = 'manual-content';
          setAvailableChapterNos(manualChapterNos);
          setSelectedChapterNos((prev) => pickChapterNos(manualChapterNos, prev, scopeAtRun, scopeKey));
          setChapterSelectionScope(scopeKey);
          setChapterOptionsMessage('小说库里暂未匹配到该书，已回退为右侧粘贴正文识别出的章节。提交时会先自动归档到“其他平台/手动粘贴”。');
          setIsLoadingChapterNos(false);
          return;
        }
        setFetchedPreviewLines(DEFAULT_PREVIEW_LINES);
        setDetectedStyleCategory(fallbackStyleCategory);
        setDetectedRawCategory(fallbackRawCategory);
        setAvailableChapterNos([]);
        setSelectedChapterNos([]);
        setChapterSelectionScope('');
        setChapterOptionsMessage(
          metaApplied
            ? `已根据监控/小说库缓存带入书籍信息，但本地小说库还没有这本书的正文文件，暂时无法识别制作章节。请先把该书导入小说库或在右侧粘贴正文后再制作。\n\n${CHAPTER_RECOGNITION_TROUBLESHOOT}`
            : `可制作章节识别失败（/api 未返回正文或 404）。请核对书名/书籍 ID 与小说库，并检查是否已开 npm run api 且页面非 file:// 打开。\n\n${CHAPTER_RECOGNITION_TROUBLESHOOT}`,
        );
        setIsLoadingChapterNos(false);
      }
    }, 300);

    if (cached) {
      const cachedResult = cached;
      const nextLines = preprocessNovelBodyForPreview(cachedResult.content);
      setFetchedPreviewLines(nextLines.length > 0 ? nextLines : DEFAULT_PREVIEW_LINES);
      setDetectedStyleCategory(cachedResult.styleCategory || fallbackStyleCategory);
      setDetectedRawCategory(String(cachedResult.categoryText || fallbackRawCategory || '').trim());
      const chapterNos =
        cachedResult.chapterNos && cachedResult.chapterNos.length > 0
          ? cachedResult.chapterNos
          : extractChapterNumbersForProduction(cachedResult.content);
      const scopeKey = `${platform}|${String(cachedResult.sourceBookId || trimmedId || '').trim()}|${String(cachedResult.title || trimmedName || '').trim()}`;
      setAvailableChapterNos(chapterNos);
      setSelectedChapterNos((prev) => pickChapterNos(chapterNos, prev, scopeAtRun, scopeKey));
      setChapterSelectionScope(scopeKey);
      if (chapterNos.length > 0) {
        const defaultNos = chapterNos.slice(0, Math.min(2, chapterNos.length));
        setChapterOptionsMessage(
          `已复用本地缓存（与「阅读」页相同规则识别章节），默认勾选 ${defaultNos.map((no) => `第${String(no).padStart(2, '0')}章`).join('、')}；后台会静默校验。`,
        );
      } else {
        setChapterOptionsMessage(
          `已读取本地缓存，但尚未解析出任何章节，等待接口结果或按下方处理。\n\n${CHAPTER_RECOGNITION_TROUBLESHOOT}`,
        );
      }
      setIsLoadingChapterNos(false);
    }

    return () => {
      isCancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    initialData?.rawCategoryText,
    initialData?.styleCategory,
    initialData?.bookId,
    String(initialData?.selectedChapterNos?.join() || ''),
    novelId,
	    novelName,
	    videoTitle,
	    platform,
    novelContentRefreshKey,
    manualChapterNos,
    hasManualNovelContent,
    isOtherPlatform,
    pickChapterNos,
  ]);

  const handleAiChapterSplit = React.useCallback(async () => {
    const id = novelId.trim();
    if (!id) {
      setAiChapterSplitMessage('请先填写 IAP 书籍 ID（与小说库内该书一致）');
      return;
    }
    if (
      !window.confirm(
        '将调用本地 Python + 大模型对「小说库」中该书的 txt 做 AI 切章，并仅生成章节 sidecar，不改原始 txt。可能耗时数分钟。确定继续？',
      )
    ) {
      return;
    }
    setAiChapterSplitBusy(true);
    setAiChapterSplitMessage(null);
    try {
      const r = await api.postNovelAiChapterSplit(id);
      const { tasks } = normalizeVideoTaskEnqueueResult(r);
      const task = tasks[0];
      if (!task) {
        throw new Error('AI 切章任务提交成功，但未返回可跟踪的任务编号');
      }
      setAiChapterTaskId(task.id);
      setAiChapterSplitMessage(
        r.deduped
          ? '该书已有 AI 切章任务在后台进行，已继续跟踪它的执行进度。'
          : 'AI 切章任务已进入后台队列。完成后会自动刷新章节选项。',
      );
    } catch (e) {
      setAiChapterTaskId(null);
      setAiChapterSplitMessage(formatAiChapterSplitRequestError(e));
      setAiChapterSplitBusy(false);
    }
  }, [novelId, novelName]);

  const previewLines = React.useMemo(() => {
    if (isNovelContentHtmlVisuallyEmpty(novelContentHtml)) {
      return fetchedPreviewLines;
    }
    let next = preprocessNovelBodyForPreview(novelContentHtml);
    if (next.length === 0) {
      next = lightPreviewLinesFromHtml(novelContentHtml);
    }
    return next.length > 0 ? next : fetchedPreviewLines;
  }, [novelContentHtml, fetchedPreviewLines]);

  const backgroundMaterials = React.useMemo(
    () => materials.filter((material) => material.type === 'Background'),
    [materials],
  );
  const topLayerMaterials = React.useMemo(
    () => materials.filter((material) => material.type === 'TopLayer'),
    [materials],
  );
  const endFrameMaterials = React.useMemo(
    () => materials.filter((material) => material.type === 'EndFrame'),
    [materials],
  );
  const bgmMaterials = React.useMemo(
    () => materials.filter((material) => isLikelyBgmMaterial(material)),
    [materials],
  );
  const styleMatchedBackgroundMaterials = React.useMemo(() => {
    if (bypassStoryMaterialCategoryScope || !detectedStyleCategory) return [];
    return backgroundMaterials.filter((material) => material.category === detectedStyleCategory);
  }, [backgroundMaterials, bypassStoryMaterialCategoryScope, detectedStyleCategory]);
  const styleMatchedBgmMaterials = React.useMemo(() => {
    if (bypassStoryMaterialCategoryScope || !detectedStyleCategory) return [];
    return bgmMaterials.filter((material) => material.category === detectedStyleCategory);
  }, [bgmMaterials, bypassStoryMaterialCategoryScope, detectedStyleCategory]);
  const scopedBackgroundMaterials = React.useMemo(() => {
    if (bypassStoryMaterialCategoryScope) {
      return backgroundMaterials;
    }
    if (detectedStyleCategory && styleMatchedBackgroundMaterials.length > 0) {
      return styleMatchedBackgroundMaterials;
    }
    return backgroundMaterials;
  }, [backgroundMaterials, bypassStoryMaterialCategoryScope, detectedStyleCategory, styleMatchedBackgroundMaterials]);
  const scopedBgmMaterials = React.useMemo(() => {
    if (bypassStoryMaterialCategoryScope) {
      return bgmMaterials;
    }
    if (detectedStyleCategory && styleMatchedBgmMaterials.length > 0) {
      return styleMatchedBgmMaterials;
    }
    return bgmMaterials;
  }, [bgmMaterials, bypassStoryMaterialCategoryScope, detectedStyleCategory, styleMatchedBgmMaterials]);
  const selectedBgmMaterial = React.useMemo((): Material | null => {
    if (!selectedBgmId) return null;
    return bgmMaterials.find((m) => m.id === selectedBgmId) ?? null;
  }, [bgmMaterials, selectedBgmId]);
  const selectedBackgroundMaterial = React.useMemo((): Material | null => {
    if (!selectedBackgroundId) return null;
    return backgroundMaterials.find((m) => m.id === selectedBackgroundId) ?? null;
  }, [backgroundMaterials, selectedBackgroundId]);
  const selectedTopLayerMaterial = React.useMemo((): Material | null => {
    if (!selectedTopLayerId) return null;
    return topLayerMaterials.find((m) => m.id === selectedTopLayerId) ?? null;
  }, [topLayerMaterials, selectedTopLayerId]);
  const selectedEndFrameMaterial = React.useMemo((): Material | null => {
    if (!selectedEndFrameId) return null;
    return endFrameMaterials.find((m) => m.id === selectedEndFrameId) ?? null;
  }, [endFrameMaterials, selectedEndFrameId]);
  const bgmMaterialsByCategory = React.useMemo(() => groupMaterialsByCategory(bgmMaterials), [bgmMaterials]);
  const scopedBgmMaterialsByCategory = React.useMemo(
    () => groupMaterialsByCategory(scopedBgmMaterials),
    [scopedBgmMaterials],
  );
  const backgroundMaterialsByCategory = React.useMemo(
    () => groupMaterialsByCategory(scopedBackgroundMaterials),
    [scopedBackgroundMaterials],
  );
  const backgroundCategories = React.useMemo(
    () => backgroundMaterialsByCategory.map(([category]) => category),
    [backgroundMaterialsByCategory],
  );
  const bgmCategories = React.useMemo(
    () => scopedBgmMaterialsByCategory.map(([category]) => category),
    [scopedBgmMaterialsByCategory],
  );
  const otherPlatformBackgroundMaterials = React.useMemo(() => {
    if (!otherPlatformBackgroundCategory) return [];
    return scopedBackgroundMaterials.filter(
      (material) => getMaterialCategoryLabel(material) === otherPlatformBackgroundCategory,
    );
  }, [otherPlatformBackgroundCategory, scopedBackgroundMaterials]);
  const otherPlatformBgmMaterials = React.useMemo(() => {
    if (!otherPlatformBgmCategory) return [];
    return scopedBgmMaterials.filter((material) => getMaterialCategoryLabel(material) === otherPlatformBgmCategory);
  }, [otherPlatformBgmCategory, scopedBgmMaterials]);
  const previewRandomBackgroundMaterial = React.useMemo(() => {
    if (bypassStoryMaterialCategoryScope) {
      return scopedBackgroundMaterials[0] ?? null;
    }
    if (styleMatchedBackgroundMaterials.length > 0) {
      return styleMatchedBackgroundMaterials[0];
    }
    return null;
  }, [bypassStoryMaterialCategoryScope, scopedBackgroundMaterials, styleMatchedBackgroundMaterials]);
  const previewBackground = React.useMemo(() => {
    if (backgroundMode === 'specific' && selectedBackgroundId) {
      const picked = backgroundMaterials.find((m) => m.id === selectedBackgroundId);
      if (picked?.url) return picked.url;
    }
    if (backgroundMode === 'random') {
      return previewRandomBackgroundMaterial?.url || DEFAULT_PREVIEW_BACKGROUND;
    }
    return DEFAULT_PREVIEW_BACKGROUND;
  }, [backgroundMode, selectedBackgroundId, backgroundMaterials, previewRandomBackgroundMaterial]);

  React.useEffect(() => {
    if (selectedBackgroundId === undefined && scopedBackgroundMaterials.length > 0) {
      if (bypassStoryMaterialCategoryScope && backgroundMode === 'specific') {
        setSelectedBackgroundId(null);
        return;
      }
      setSelectedBackgroundId(scopedBackgroundMaterials[0].id);
      return;
    }
    if (selectedBackgroundId && !scopedBackgroundMaterials.some((material) => material.id === selectedBackgroundId)) {
      setSelectedBackgroundId(scopedBackgroundMaterials[0]?.id ?? null);
    }
  }, [backgroundMode, bypassStoryMaterialCategoryScope, scopedBackgroundMaterials, selectedBackgroundId]);

  React.useEffect(() => {
    if (selectedBgmId === undefined && scopedBgmMaterials.length > 0) {
      if (bypassStoryMaterialCategoryScope && bgmMode === 'specific') {
        setSelectedBgmId(null);
        return;
      }
      setSelectedBgmId(scopedBgmMaterials[0].id);
      return;
    }
    if (selectedBgmId && !scopedBgmMaterials.some((material) => material.id === selectedBgmId)) {
      setSelectedBgmId(scopedBgmMaterials[0]?.id ?? null);
    }
  }, [bgmMode, bypassStoryMaterialCategoryScope, scopedBgmMaterials, selectedBgmId]);

  React.useEffect(() => {
    if (!bypassStoryMaterialCategoryScope) {
      setOtherPlatformMaterialPicker(null);
      return;
    }
    if (selectedBackgroundMaterial) {
      const category = getMaterialCategoryLabel(selectedBackgroundMaterial);
      if (otherPlatformBackgroundCategory !== category) {
        setOtherPlatformBackgroundCategory(category);
      }
      return;
    }
    if (!otherPlatformBackgroundCategory || !backgroundCategories.includes(otherPlatformBackgroundCategory)) {
      setOtherPlatformBackgroundCategory(backgroundCategories[0] ?? '');
    }
  }, [
    backgroundCategories,
    bypassStoryMaterialCategoryScope,
    otherPlatformBackgroundCategory,
    selectedBackgroundMaterial,
  ]);

  React.useEffect(() => {
    if (!bypassStoryMaterialCategoryScope) return;
    if (selectedBgmMaterial) {
      const category = getMaterialCategoryLabel(selectedBgmMaterial);
      if (otherPlatformBgmCategory !== category) {
        setOtherPlatformBgmCategory(category);
      }
      return;
    }
    if (!otherPlatformBgmCategory || !bgmCategories.includes(otherPlatformBgmCategory)) {
      setOtherPlatformBgmCategory(bgmCategories[0] ?? '');
    }
  }, [bgmCategories, bypassStoryMaterialCategoryScope, otherPlatformBgmCategory, selectedBgmMaterial]);

  const pickerKind = otherPlatformMaterialPicker;
  const pickerTitle = pickerKind === 'background' ? '背景图' : pickerKind === 'bgm' ? 'BGM' : '';
  const pickerCategories = pickerKind === 'background' ? backgroundCategories : bgmCategories;
  const pickerSelectedCategory = pickerKind === 'background' ? otherPlatformBackgroundCategory : otherPlatformBgmCategory;
  const pickerMaterials = pickerKind === 'background' ? otherPlatformBackgroundMaterials : otherPlatformBgmMaterials;
  const pickerSelectedId = pickerKind === 'background' ? selectedBackgroundId : selectedBgmId;

  const buildProducerSettingsSnapshot = React.useCallback((): string => {
    const snapshot: PersistedProducerSettings = {
      novelName,
      novelId,
      platform,
      videoTitle,
      detectedStyleCategory,
      detectedRawCategory,
      selectedChapterNos,
      chapterSelectionScope,
      backgroundMode,
      selectedBackgroundId: selectedBackgroundId === undefined ? undefined : selectedBackgroundId,
      selectedTopLayerId,
      selectedEndFrameId,
      bgmMode,
      selectedBgmId: selectedBgmId === undefined ? undefined : selectedBgmId,
      selectedBatchTemplateId,
      fontSizePx,
      lineSpacingPx,
      paragraphLineHeight,
      paragraphGapEm,
      letterSpacingMode,
      indentMode,
      headerHeight,
      footerHeight,
      scrollStart,
      contentWidth,
      scrollSpeed,
      maxRenderSource,
      startTime,
      novelContentHtml,
      novelContentSettings,
    };
    return JSON.stringify(snapshot);
  }, [
    novelName,
    novelId,
    platform,
    videoTitle,
    detectedStyleCategory,
    detectedRawCategory,
    selectedChapterNos,
    chapterSelectionScope,
    backgroundMode,
    selectedBackgroundId,
    selectedTopLayerId,
    selectedEndFrameId,
    bgmMode,
    selectedBgmId,
    selectedBatchTemplateId,
    fontSizePx,
    lineSpacingPx,
    paragraphLineHeight,
    paragraphGapEm,
    letterSpacingMode,
    indentMode,
    headerHeight,
    footerHeight,
    scrollStart,
    contentWidth,
    scrollSpeed,
    maxRenderSource,
    startTime,
    novelContentHtml,
    novelContentSettings,
  ]);

  const buildBatchTemplateConfig = React.useCallback((): BatchVideoTemplateConfig => {
    return normalizeBatchVideoTemplateConfig({
      fontSizePx,
      lineSpacingPx,
      paragraphLineHeight,
      paragraphGapEm,
      letterSpacingMode,
      indentMode,
      headerHeight,
      footerHeight,
      scrollStart,
      contentWidth,
      scrollSpeed,
    });
  }, [
    contentWidth,
    fontSizePx,
    footerHeight,
    headerHeight,
    indentMode,
    letterSpacingMode,
    lineSpacingPx,
    paragraphGapEm,
    paragraphLineHeight,
    scrollSpeed,
    scrollStart,
  ]);

  const applyBatchTemplateConfig = React.useCallback((config: BatchVideoTemplateConfig) => {
    const next = normalizeBatchVideoTemplateConfig(config);
    setFontSizePx(next.fontSizePx);
    setLineSpacingPx(next.lineSpacingPx);
    setParagraphLineHeight(next.paragraphLineHeight);
    setParagraphGapEm(next.paragraphGapEm);
    setLetterSpacingMode(next.letterSpacingMode);
    setIndentMode(next.indentMode);
    setHeaderHeight(next.headerHeight);
    setFooterHeight(next.footerHeight);
    setScrollStart(next.scrollStart);
    setContentWidth(next.contentWidth);
    setScrollSpeed(next.scrollSpeed);
  }, []);

  const runCloneToNewPage = React.useCallback(() => {
    const json = buildProducerSettingsSnapshot();
    onCloneToNewPage?.(json);
  }, [buildProducerSettingsSnapshot, onCloneToNewPage]);

  const handleCloneButtonClick = React.useCallback(() => {
    if (!onCloneToNewPage) return;
    runCloneToNewPage();
  }, [onCloneToNewPage, runCloneToNewPage]);

  const handleSaveBatchTemplate = React.useCallback(async () => {
    const name = batchTemplateName.trim();
    if (!name || isSavingBatchTemplate) return;
    setIsSavingBatchTemplate(true);
    setTemplateMessage(null);
    try {
      const created = await api.createBatchVideoTemplate({
        id: `BVT${Date.now()}`,
        name,
        config: buildBatchTemplateConfig(),
      });
      setBatchTemplates((prev) => [created, ...prev]);
      setSelectedBatchTemplateId(created.id);
      setTemplateMessage(`批量模板已保存：${created.name}`);
      setBatchTemplateName('');
      setIsTemplateModalOpen(false);
    } catch (err) {
      setTemplateMessage(`批量模板保存失败：${err instanceof Error ? err.message : '无法连接本地 API'}`);
    } finally {
      setIsSavingBatchTemplate(false);
    }
  }, [batchTemplateName, buildBatchTemplateConfig, isSavingBatchTemplate]);

  const waitForChapterChildTasks = React.useCallback(
    async (parentTaskId: string, expectedCount: number) => {
      const startedAt = Date.now();
      const timeoutMs = 30_000;
      while (Date.now() - startedAt < timeoutMs) {
        try {
          const tasks = await api.getRuntimeTasks({ ids: [parentTaskId] });
          const parentTask = tasks.find((task) => task.id === parentTaskId);
          if (!parentTask) {
            return { ready: false, childCount: 0, failed: false };
          }
          const childCount = Array.isArray(parentTask.childTaskIds) ? parentTask.childTaskIds.length : 0;
          if (childCount > 0) {
            return {
              ready: true,
              childCount,
              failed: childCount < expectedCount,
            };
          }
          if (parentTask.status === 'Failed') {
            return { ready: false, childCount: 0, failed: true };
          }
        } catch {
          return { ready: false, childCount: 0, failed: false };
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
      }
      return { ready: false, childCount: 0, failed: false };
    },
    [],
  );

  const handleCreateTask = async () => {
    const finalBookName = novelName.trim();
    const finalBookId = novelId.trim();
    const rawContent = hasManualNovelContent ? novelContentHtml : '';
    const effectiveBookName = finalBookName || videoTitle.trim();
    const chapterSourceNos = availableChapterNos.length > 0 ? availableChapterNos : manualChapterNos;
    const bypassChapterSelection = isOtherPlatform;
    const chapterNos = bypassChapterSelection
      ? []
      : normalizeChapterNos(selectedChapterNos).filter((no) => chapterSourceNos.includes(no));

    if (!effectiveBookName && !finalBookId && !rawContent.trim()) {
      setTaskMessage('任务提交失败：请先选择小说、填写小说名称 / 书籍 ID，或在右侧粘贴小说正文。');
      return;
    }
    if (!bypassChapterSelection && chapterSourceNos.length > 0 && chapterNos.length === 0) {
      setTaskMessage('任务提交失败：请至少勾选一个要制作的章节。');
      return;
    }
    if (backgroundMode === 'specific' && !selectedBackgroundId) {
      setTaskMessage(
        bypassStoryMaterialCategoryScope
          ? '任务提交失败：请先选择背景分类，并在弹窗列表里指定一张背景图。'
          : '任务提交失败：当前风格下没有可用背景图，请先补充对应分类素材，或切回“随机匹配”。',
      );
      return;
    }
    if (bgmMode === 'specific' && !selectedBgmId) {
      setTaskMessage(
        bypassStoryMaterialCategoryScope
          ? '任务提交失败：请先选择 BGM 分类，并在弹窗列表里指定一首背景音乐。'
          : '任务提交失败：请选择一首背景音乐，或将音频 BGM 改为「随机」。',
      );
      return;
    }

    setIsSubmitting(true);
    setTaskMessage(null);
    try {
      const layout = {
        ...buildVideoLayoutFromTemplateConfig(buildBatchTemplateConfig()),
      };
      const maxRenderTasks = chapterNos.length > 0 ? undefined : (isOtherPlatform ? 1 : (maxRenderSource === 'library' ? 2 : 1));
      const raw = await api.createVideoTask({
        bookName: effectiveBookName || undefined,
        bookId: finalBookId || undefined,
        platform,
        contentSource: 'original',
        rawContent: rawContent || undefined,
        chapterTitle: videoTitle.trim() || '自动批量生产',
        chapterNos: chapterNos.length > 0 ? chapterNos : undefined,
        maxRenderTasks,
        backgroundId: backgroundMode === 'specific' ? (selectedBackgroundId ?? null) : undefined,
        topLayerId: selectedTopLayerId,
        endFrameId: selectedEndFrameId,
        bgmId: bgmMode === 'specific' ? (selectedBgmId ?? null) : undefined,
        layout,
      });
      const { tasks, total } = normalizeVideoTaskEnqueueResult(raw);
      const chapterLabel = chapterNos.length > 0
        ? chapterNos.map((no) => `第${String(no).padStart(2, '0')}章`).join('、')
        : '';
      const parentTaskId = tasks[0]?.id;
      if (chapterNos.length > 1) {
        setTaskMessage(`正在拆分 ${chapterNos.length} 个章节任务：${chapterLabel}。拆分完成后会自动跳转到视频库。`);
        if (parentTaskId) {
          const split = await waitForChapterChildTasks(parentTaskId, chapterNos.length);
          if (split.ready) {
            setTaskMessage(
              split.childCount >= chapterNos.length
                ? `已按勾选章节入队：${chapterLabel}。视频库已展开 ${split.childCount} 条在制任务。`
                : `已按勾选章节入队：${chapterLabel}。其中 ${split.childCount}/${chapterNos.length} 条已进入视频库队列，其余章节请留意预处理结果。`,
            );
          } else if (split.failed) {
            setTaskMessage(`章节任务拆分失败：${chapterLabel}。请查看任务日志定位具体章节。`);
          } else {
            setTaskMessage(`已按勾选章节提交：${chapterLabel}。章节拆分较慢，稍后会继续在视频库显示对应任务。`);
          }
        } else {
          setTaskMessage(`已按勾选章节入队：${chapterLabel}，完成后可在视频库查看对应成片与日志。`);
        }
      } else if (chapterNos.length === 1) {
        setTaskMessage(`已入队 ${chapterLabel} 的视频任务，完成后可在视频库查看对应成片与日志。`);
      } else if (total > 1) {
        setTaskMessage(
          `已入队 ${total} 个子任务（对应脚本任务 01～${String(total).padStart(2, '0')}），视频库可分别查看进度与日志`,
        );
      } else {
        const t = tasks[0];
        setTaskMessage(
          t?.title
            ? `任务已提交：${t.title}（完成后请在视频库下载）`
            : `任务已提交（共 ${Math.max(total, tasks.length)} 条），请在视频库查看进度`,
        );
      }
      onGoToVideoLibrary?.();
    } catch (err) {
      setTaskMessage(`任务提交失败：${err instanceof Error ? err.message : '无法连接本地 API'}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-140px)] animate-in fade-in duration-300">
      {/* Header Info */}
      <div className="flex items-center justify-between mb-4 pb-2 border-b border-slate-100">
        <h2 className="text-sm font-bold text-slate-800">制作视频</h2>
        <button className="p-1 text-slate-400 hover:text-slate-600">
          <X size={18} />
        </button>
      </div>

      <div className="flex-1 flex gap-6 overflow-hidden">
        {/* Left Column: Basic Info & Typography */}
        <div className="w-[280px] flex-shrink-0 flex flex-col gap-4 overflow-y-auto pr-2 custom-scrollbar">
          <div className="space-y-4">
            {/* Essential Inputs */}
            <div className="space-y-3">
              <div>
                <label className="text-[11px] font-bold text-slate-500 mb-1.5 flex items-center gap-1">
                  视频名称
                </label>
                <input 
                  type="text" 
                  placeholder="请输入视频名称" 
                  className="w-full px-3 py-1.5 rounded border border-slate-200 text-xs focus:ring-1 focus:ring-blue-500 outline-none" 
                  value={videoTitle}
                  onChange={(e) => setVideoTitle(e.target.value)}
                />
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 mb-1.5 block">平台</label>
                <div className="flex flex-wrap gap-4">
                  {PRODUCER_PLATFORMS.map((p) => (
                    <label key={p} className="flex items-center gap-1.5 cursor-pointer group">
                      <input 
                        type="radio" 
                        name="platform" 
                        checked={platform === p}
                        onChange={() => handlePlatformChange(p)}
                        className="w-3.5 h-3.5 accent-blue-600" 
                      />
                      <span className="text-xs text-slate-600 font-medium group-hover:text-blue-600 transition-colors">{p}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 mb-1.5 flex items-center gap-1">
                  小说名称
                </label>
                <input 
                  type="text" 
                  placeholder="请输入小说名称" 
                  className="w-full px-3 py-1.5 rounded border border-slate-200 text-xs focus:ring-1 focus:ring-blue-500 outline-none" 
                  value={novelName}
                  onChange={(e) => setNovelName(e.target.value)}
                />
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 mb-1.5 block">
                  {isOtherPlatform ? '书籍ID（可空，可删除）' : 'IAP书籍ID'}
                </label>
                <div className="relative">
                  <input 
                    type="text" 
                    placeholder={isOtherPlatform ? '其他平台可留空' : '请输入书籍ID'}
                    className="w-full rounded border border-slate-200 px-3 py-1.5 pr-8 text-xs outline-none focus:ring-1 focus:ring-blue-500" 
                    value={novelId}
                    onChange={(e) => setNovelId(e.target.value)}
                  />
                  {novelId.trim() && (
                    <button
                      type="button"
                      onClick={() => setNovelId('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[10px] font-bold text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      title="清空书籍 ID"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 mb-1.5 block">制作章节</label>
                {isOtherPlatform ? (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
                    <p className="text-[10px] font-bold text-amber-800">其他平台模式：无需选择章节</p>
                    <p className="mt-1 text-[10px] leading-relaxed text-amber-700">
                      请把其他平台正文粘贴到右侧小说内容框。提交后系统会自动保存到小说库并制作第一个可渲染任务；左侧书籍 ID 可留空、修改或清空。
                    </p>
                    {hasManualNovelContent ? (
                      <p className="mt-2 text-[10px] text-emerald-700">已检测到右侧正文，可以直接点击下方「创建任务」。</p>
                    ) : (
                      <p className="mt-2 text-[10px] text-amber-700">还没有检测到右侧正文，粘贴后即可制作。</p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[10px] font-medium text-slate-600">
                        {isLoadingChapterNos
                          ? '正在识别当前小说可制作的章节...'
                          : availableChapterNos.length > 0
                            ? `当前共识别到 ${availableChapterNos.length} 个可制作章节，默认勾选前两章`
                            : '当前还没有可勾选的章节'}
                      </p>
                      {availableChapterNos.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedChapterNos(availableChapterNos)}
                          className="text-[10px] font-medium text-blue-600 hover:text-blue-700"
                        >
                          全选
                        </button>
                      )}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {availableChapterNos.length > 0 ? (
                        availableChapterNos.map((chapterNo) => {
                          const checked = selectedChapterNos.includes(chapterNo);
                          return (
                            <button
                              key={chapterNo}
                              type="button"
                              onClick={() => {
                                setSelectedChapterNos((prev) => {
                                  const current = normalizeChapterNos(prev);
                                  if (current.includes(chapterNo)) {
                                    return current.filter((no) => no !== chapterNo);
                                  }
                                  return normalizeChapterNos([...current, chapterNo]);
                                });
                              }}
                              className={`rounded-full border px-2.5 py-1 text-[10px] font-medium transition ${
                                checked
                                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                              }`}
                            >
                              第{String(chapterNo).padStart(2, '0')}章
                            </button>
                          );
                        })
                      ) : (
                        <span className="text-[10px] text-slate-400">
                          {isLoadingChapterNos ? '章节识别中...' : '输入正确的小说名称或书籍 ID 后，这里会列出可制作章节。'}
                        </span>
                      )}
                    </div>
                    {chapterOptionsMessage && (
                      <p className="mt-2 text-[10px] leading-relaxed text-slate-500 whitespace-pre-line">
                        {chapterOptionsMessage}
                      </p>
                    )}
                    {selectedChapterNos.length > 0 && (
                      <p className="mt-1 text-[10px] text-blue-600">
                        当前制作：共 {normalizeChapterNos(selectedChapterNos).length} 章，
                        {normalizeChapterNos(selectedChapterNos).map((no) => `第${String(no).padStart(2, '0')}章`).join('、')}
                      </p>
                    )}
                    <div className="mt-3 flex flex-col gap-1.5 border-t border-slate-200/80 pt-2.5">
                      <p className="text-[10px] font-bold text-slate-600">AI 切章（可选）</p>
                      <p className="text-[9px] leading-relaxed text-slate-500">
                        走本地 Python「通义/DeepSeek 等」在入库 txt 上按章切开并生成章节 sidecar；随后上表章节会按 sidecar 重算。需本机已配置
                        <code className="mx-0.5 rounded bg-slate-100 px-0.5">ai_novel_chapter/.env</code>。
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={!novelId.trim() || aiChapterSplitBusy}
                          onClick={() => {
                            void handleAiChapterSplit();
                          }}
                          className="rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1 text-[10px] font-bold text-violet-800 hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {aiChapterSplitBusy ? 'AI 切章处理中（勿关页）…' : '生成该书的 AI 章节 sidecar'}
                        </button>
                      </div>
                      {aiChapterSplitMessage && (
                        <p
                          className={`text-[9px] leading-relaxed ${
                            aiChapterSplitMessage.includes('失败') || aiChapterSplitMessage.includes('配')
                              ? 'text-rose-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {aiChapterSplitMessage}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 mb-1.5 flex items-center gap-1">
                  <span className="text-rose-500">*</span> 视频比例
                </label>
                <select className="w-full px-3 py-1.5 rounded border border-slate-200 text-xs bg-slate-50 appearance-none cursor-pointer outline-none focus:ring-1 focus:ring-blue-500">
                  <option>9:16</option>
                  <option>16:9</option>
                  <option>1:1</option>
                </select>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-500 mb-1.5 block">预设配置</label>
                <select
                  value={selectedBatchTemplateId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedBatchTemplateId(nextId);
                    const template = batchTemplates.find((item) => item.id === nextId);
                    if (template) {
                      applyBatchTemplateConfig(template.config);
                      setTemplateMessage(`已套用批量模板：${template.name}`);
                    } else {
                      setTemplateMessage(null);
                    }
                  }}
                  className="w-full px-3 py-1.5 rounded border border-slate-200 text-xs outline-none"
                >
                  <option value="">选择批量模板</option>
                  {batchTemplates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                    </option>
                  ))}
                </select>
                <p className={`mt-1 text-[10px] font-medium ${batchTemplatesError ? 'text-rose-500' : 'text-slate-400'}`}>
                  {batchTemplatesError
                    ? `批量模板读取失败：${batchTemplatesError}`
                    : batchTemplates.length > 0
                      ? `已保存 ${batchTemplates.length} 个批量模板，切换后会直接套用当前版式参数`
                      : '还没有保存过批量模板，可先调好版式后点击上方“保存为批量模版”'}
                </p>
                {templateMessage && (
                  <p className={`mt-1 text-[10px] font-bold ${templateMessage.includes('失败') ? 'text-rose-500' : 'text-emerald-600'}`}>
                    {templateMessage}
                  </p>
                )}
              </div>
            </div>

            {/* Typography Detail Config */}
            <div className="pt-4 border-t border-slate-100 space-y-3">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-widest block">文字样式</span>
              
              <div className="grid grid-cols-1 gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600 font-bold w-16">字体大小:</span>
                  <select
                    value={fontSizePx}
                    onChange={(e) => setFontSizePx(Number(e.target.value))}
                    className="flex-1 px-2 py-1 rounded border border-slate-100 text-[11px] outline-none bg-slate-50"
                  >
                    {[24, 28, 30, 32, 36, 40].map((n) => (
                      <option key={n} value={n}>
                        {n}px
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600 font-bold w-16">行间距:</span>
                  <select
                    value={lineSpacingPx}
                    onChange={(e) => setLineSpacingPx(Number(e.target.value))}
                    className="flex-1 px-2 py-1 rounded border border-slate-100 text-[11px] outline-none bg-slate-50"
                  >
                    {[6, 8, 10, 12, 14, 16].map((n) => (
                      <option key={n} value={n}>
                        {n}px
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600 font-bold w-16">段落行高:</span>
                  <select
                    value={String(paragraphLineHeight)}
                    onChange={(e) => setParagraphLineHeight(Number(e.target.value))}
                    className="flex-1 px-2 py-1 rounded border border-slate-100 text-[11px] outline-none bg-slate-50"
                  >
                    {([1, 1.2, 1.5] as const).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600 font-bold w-16">段落间距:</span>
                  <select
                    value={String(paragraphGapEm)}
                    onChange={(e) => setParagraphGapEm(Number(e.target.value) as 0.5 | 1)}
                    className="flex-1 px-2 py-1 rounded border border-slate-100 text-[11px] outline-none bg-slate-50"
                  >
                    <option value={0.5}>0.5em</option>
                    <option value={1}>1.0em</option>
                  </select>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600 font-bold w-16">字间距:</span>
                  <select
                    value={letterSpacingMode}
                    onChange={(e) => setLetterSpacingMode(e.target.value as 'default' | 'loose')}
                    className="flex-1 px-2 py-1 rounded border border-slate-100 text-[11px] outline-none bg-slate-50"
                  >
                    <option value="default">默认</option>
                    <option value="loose">松散</option>
                  </select>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-600 font-bold w-16">缩进:</span>
                  <select
                    value={indentMode}
                    onChange={(e) => setIndentMode(e.target.value as 'none' | 'firstLine')}
                    className="flex-1 px-2 py-1 rounded border border-slate-100 text-[11px] outline-none bg-slate-50"
                  >
                    <option value="none">无缩进</option>
                    <option value="firstLine">每段首行两字符</option>
                  </select>
                </div>
                <p className="text-[9px] text-slate-400 leading-tight -mt-0.5 pl-0">
                  开启后，每个正文段落首行缩进约 2 个汉字宽（预览里每条为一段），与常见纸质分段排版一致。
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Center Canvas */}
        <div className="flex-1 flex flex-col bg-slate-100/50 rounded-lg border border-slate-200 overflow-hidden relative min-w-[400px]">
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1.5">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onNewBlankPage?.()}
                disabled={!onNewBlankPage}
                className="px-4 py-1.5 bg-white border border-slate-200 text-blue-600 text-xs font-bold rounded shadow-sm hover:bg-slate-50 transition-all flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                title="新标签：空白制作页，数据独立保存"
              >
                <Plus size={14} /> 新增
              </button>
              <button
                type="button"
                onClick={handleCloneButtonClick}
                disabled={!onCloneToNewPage}
                className="px-4 py-1.5 bg-white border border-slate-200 text-emerald-600 text-xs font-bold rounded shadow-sm hover:bg-slate-50 transition-all flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                title="新标签：复制当前全部设置与正文到独立会话"
              >
                <RotateCcw size={14} /> 复制
              </button>
              <button
                type="button"
                onClick={() => {
                  setBatchTemplateName((videoTitle || novelName || '').trim());
                  setIsTemplateModalOpen(true);
                }}
                className="px-4 py-1.5 bg-white border border-slate-200 text-violet-600 text-xs font-bold rounded shadow-sm hover:bg-slate-50 transition-all flex items-center gap-1.5"
                title="保存当前版式为批量模板，不会锁定小说正文、背景图和音频素材"
              >
                <Plus size={14} /> 保存为批量模版
              </button>
            </div>
            {onNewBlankPage != null && (
              <p className="text-[9px] text-slate-400 max-w-[min(100vw,360px)] text-center leading-tight px-2">
                多开标签时各自数据独立，可并行配置不同视频任务。
              </p>
            )}
          </div>
          
          <div className="flex-1 flex items-center justify-center p-4">
            {/* The Visual Stage (9:16 Aspect Ratio) */}
            <div 
              ref={previewRef}
              className="bg-white rounded shadow-2xl relative overflow-hidden ring-1 ring-slate-300"
              style={{ 
                width: CANVAS_WIDTH * scale, 
                height: CANVAS_HEIGHT * scale 
              }}
            >
               {/* Background Layer */}
               <div className="absolute inset-0 bg-[#eef7f8]">
                  {previewBackground && (
                    <img 
                      src={previewBackground} 
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  )}
                  {/* Decorative Frame */}
                  <div className="absolute inset-[3%] border border-slate-400 opacity-20 pointer-events-none"></div>
               </div>

               {/* 滚屏正文：可视区为蓝线～红线之间；首句从绿线起算，与后端 textTop + firstLineY 一致 */}
               {(() => {
                 const visibleBandPx = Math.max(0, CANVAS_HEIGHT - footerHeight - headerHeight);
                 const bandPx = Math.max(MIN_SCROLL_BAND, visibleBandPx);
                 const leadInPx = Math.max(0, scrollStart - headerHeight);
                 const lineBoxRatio =
                   (fontSizePx * paragraphLineHeight + lineSpacingPx) / Math.max(1, fontSizePx);
                 const bodyFontPx = Math.max(8, fontSizePx * scale);
                 const hPerLinePx = bodyFontPx * lineBoxRatio;
                 const blockGapPx =
                   Math.max(0, previewLines.length - 1) * paragraphGapEm * bodyFontPx;
                 const totalTextBlockPx = previewLines.length * hPerLinePx + blockGapPx;
                 const previewTravel = Math.min(
                   900,
                   Math.max(80, totalTextBlockPx + Math.min(200, Math.round(bandPx * 0.25 * scale))),
                 );
                 const previewPixelsPerSecond = Math.max(8, scrollSpeed * scale);
                 const previewDurationSec = Math.max(1.2, previewTravel / previewPixelsPerSecond);
                 const letterSp = letterSpacingMode === 'loose' ? '0.06em' : 'normal';
                 return (
                   <div
                     className="absolute left-1/2 -translate-x-1/2 overflow-hidden z-[12] bg-black/[0.02]"
                     style={{
                       top: headerHeight * scale,
                       bottom: footerHeight * scale,
                       width: contentWidth * scale,
                     }}
                   >
                     <motion.div
                       key={`${instanceId}-${scrollSpeed}-${contentWidth}-${rollingWrapWidthPx}-${headerHeight}-${footerHeight}-${scrollStart}`}
                       animate={{ y: [0, -previewTravel] }}
                       transition={{
                         duration: previewDurationSec,
                         repeat: Infinity,
                         ease: 'linear',
                       }}
                       className="text-[#1a1a1a] mx-auto box-border"
                       style={{
                         width: rollingWrapWidthPx * scale,
                         maxWidth: '100%',
                         fontSize: bodyFontPx,
                         lineHeight: lineBoxRatio,
                         letterSpacing: letterSp,
                         paddingTop: leadInPx * scale,
                         textAlign: indentMode === 'firstLine' ? 'left' : 'center',
                       }}
                     >
                       {previewLines.map((line, index) => (
                         <p
                           key={`${line}-${index}`}
                           className="last:mb-0"
                           style={{
                             marginBottom:
                               index < previewLines.length - 1 ? `${paragraphGapEm}em` : 0,
                             textIndent: indentMode === 'firstLine' ? '2em' : undefined,
                           }}
                         >
                           {line}
                         </p>
                       ))}
                     </motion.div>
                   </div>
                 );
               })()}

               {/* 顶层图：叠在底图与滚动正文之上，pointer-events 关闭以免挡住拖线；与成片「顶层在正文上」一致 */}
               {selectedTopLayerMaterial?.url && (
                 <div
                   className="absolute inset-0 z-[20] pointer-events-none flex items-center justify-center"
                   aria-hidden
                 >
                   <img
                     key={selectedTopLayerMaterial.id}
                     src={selectedTopLayerMaterial.thumbnail || selectedTopLayerMaterial.url}
                     alt=""
                     className="h-full w-full object-contain"
                   />
                 </div>
               )}

               {/* 蓝线：正文顶裁，从下往上滚到此处为最高，超过则不显示 */}
               <button
                 type="button"
                 title="蓝线：正文显示区上边界。从下往上滚时最高到此，线外不显示小说内容— 拖动或调滑块"
                 className="absolute left-0 w-full z-[30] flex items-start justify-end cursor-ns-resize touch-none select-none bg-transparent border-0 p-0"
                 style={{ top: Math.max(0, headerHeight * scale - 4), height: 10 }}
                 onPointerDown={(e) => {
                   e.preventDefault();
                   setGuideDrag('header');
                 }}
               >
                 <span className="pointer-events-none w-full border-t-2 border-blue-500 shadow-sm" />
                 <span className="pointer-events-none absolute right-0 top-0 bg-blue-600 text-white text-[8px] px-1 font-mono rounded-sm">
                   蓝·顶裁 {headerHeight}px
                 </span>
               </button>

               {/* 绿线：首句在画面上的 Y（滚动起止参考） */}
               <button
                 type="button"
                 title="绿线：小说正文第一句话的起始位置（与成片 first-line-y 一致）— 拖动或调滑块"
                 className="absolute left-0 w-full z-[30] flex items-center justify-start cursor-ns-resize touch-none select-none bg-transparent border-0 p-0"
                 style={{ top: Math.max(0, scrollStart * scale - 4), height: 10 }}
                 onPointerDown={(e) => {
                   e.preventDefault();
                   setGuideDrag('scroll');
                 }}
               >
                 <span className="pointer-events-none w-full border-t-2 border-dashed border-emerald-500 shadow-sm" />
                 <span className="pointer-events-none absolute left-0 top-0 bg-emerald-600 text-white text-[8px] px-1 font-mono rounded-sm">
                   绿·首句 {scrollStart}px
                 </span>
               </button>

               {/* 红线：底部预留，正文不从屏幕最底冒出（可拖） */}
               <button
                 type="button"
                 title="红线：底部区域高度（正文从上方进入，不贴底边）— 拖动或调滑块"
                 className="absolute left-0 w-full z-[30] flex items-end justify-end cursor-ns-resize touch-none select-none bg-transparent border-0 p-0"
                 style={{ bottom: Math.max(0, footerHeight * scale - 4), height: 10 }}
                 onPointerDown={(e) => {
                   e.preventDefault();
                   setGuideDrag('footer');
                 }}
               >
                 <span className="pointer-events-none w-full border-t-2 border-rose-500 shadow-sm" />
                 <span className="pointer-events-none absolute right-0 bottom-0 bg-rose-600 text-white text-[8px] px-1 font-mono rounded-sm">
                   红·底区 {footerHeight}px
                 </span>
               </button>
            </div>
          </div>
        </div>

        {/* Right Column: Visual Adjustments & Content */}
        <div className="w-[340px] flex-shrink-0 flex flex-col gap-4 overflow-y-auto pl-2 custom-scrollbar">
          {/* Component Action Panel */}
          <div className="bg-white rounded border border-slate-200 p-4 shadow-sm space-y-6">
            {/* 小说内容：富文本（正文 / 段距 / 字距 / 字色 / 字号 / 字体 / 行高 / 对齐 / 列表等） */}
            <div className="space-y-1.5 min-h-0">
              <p className="text-[10px] text-slate-400 leading-snug px-0.5">
                在此输入或粘贴小说正文时，中间滚屏预览会同步更新（与成片预处理规则一致）。提交任务时，右侧有正文就会优先按该正文入库到“其他平台/手动粘贴”，再进入渲染。清空后恢复为根据书名/ID 从小说库加载的预览。HTML 会随本页其他设置保存到本地。
              </p>
              <NovelContentEditor
                className="min-w-0 w-full"
                initialHtml={novelContentHtml}
                onHtmlChange={setNovelContentHtml}
                settings={novelContentSettings}
                onSettingsChange={setNovelContentSettings}
              />
            </div>

            {/* Background Selection */}
            <div className="space-y-3">
               <label className="text-[11px] font-bold text-slate-500 block uppercase tracking-wider">滚屏底图选择</label>
               <div className="space-y-2">
                 <div className="flex gap-4">
                   {[
                     { label: '随机匹配', value: 'random' as const },
                     { label: '指定背景', value: 'specific' as const },
                   ].map((opt) => (
                     <label key={opt.value} className="flex items-center gap-1.5 cursor-pointer group">
                        <input
                          type="radio"
                          name="bg_type"
                          checked={backgroundMode === opt.value}
                          onChange={() => setBackgroundMode(opt.value)}
                          className="w-3.5 h-3.5 accent-blue-600"
                        />
                        <span className="text-[11px] text-slate-600 group-hover:text-blue-600 font-bold">{opt.label}</span>
                     </label>
                   ))}
                 </div>
                 {bypassStoryMaterialCategoryScope && backgroundMode === 'specific' ? (
                   <div className="space-y-2">
                     <div className="flex items-center gap-2">
                       <select
                         value={otherPlatformBackgroundCategory}
                         onChange={(e) => {
                           const nextCategory = e.target.value;
                           setOtherPlatformBackgroundCategory(nextCategory);
                           if (selectedBackgroundMaterial && getMaterialCategoryLabel(selectedBackgroundMaterial) !== nextCategory) {
                             setSelectedBackgroundId(null);
                           }
                         }}
                         className="flex-1 px-2 py-1.5 rounded border border-slate-200 text-xs outline-none bg-slate-50"
                       >
                         {backgroundCategories.length === 0 ? (
                           <option value="">暂无分类</option>
                         ) : (
                           backgroundCategories.map((category) => (
                             <option key={category} value={category}>
                               {category}
                             </option>
                           ))
                         )}
                       </select>
                       <button
                         type="button"
                         onClick={() => setOtherPlatformMaterialPicker('background')}
                         disabled={otherPlatformBackgroundMaterials.length === 0}
                         className="px-3 py-1.5 rounded bg-[#f59e0b] text-white text-[10px] font-bold hover:bg-[#d97706] shadow-sm disabled:opacity-60"
                       >
                         弹窗选素材
                       </button>
                     </div>
                     <p className="text-[10px] text-slate-500">
                       {selectedBackgroundMaterial
                         ? `当前已选：${getMaterialCategoryLabel(selectedBackgroundMaterial)} / ${selectedBackgroundMaterial.name}`
                         : otherPlatformBackgroundCategory
                           ? `当前分类「${otherPlatformBackgroundCategory}」下有 ${otherPlatformBackgroundMaterials.length} 张背景图，请从弹窗里选 1 张`
                           : '请先选择一个背景分类'}
                     </p>
                   </div>
                 ) : (
                   <div className="flex items-center gap-2">
                      <select
                        value={selectedBackgroundId ?? scopedBackgroundMaterials[0]?.id ?? '__empty__'}
                        onChange={(e) => setSelectedBackgroundId(e.target.value)}
                         disabled={backgroundMode !== 'specific'}
                        className="flex-1 px-2 py-1.5 rounded border border-slate-200 text-xs outline-none bg-slate-50 disabled:opacity-60"
                      >
                         {scopedBackgroundMaterials.length === 0 && (
                           <option value="__empty__">
                             {bypassStoryMaterialCategoryScope ? '当前没有可用背景图素材' : '当前风格暂无可用背景图'}
                           </option>
                         )}
                         {scopedBackgroundMaterials.map((material) => (
                           <option key={material.id} value={material.id}>
                             {material.category ? `${material.category} / ${material.name}` : material.name}
                           </option>
                         ))}
                      </select>
                      <button className="px-3 py-1.5 bg-[#f59e0b] text-white rounded text-[10px] font-bold hover:bg-[#d97706] shadow-sm">
                        {backgroundMode === 'specific' ? '已指定' : '随机中'}
                      </button>
                   </div>
                 )}
                 <p className={`text-[10px] font-medium ${materialsError ? 'text-rose-500' : 'text-slate-400'}`}>
                   {materialsError
                     ? `背景素材读取失败：${materialsError}`
                     : bypassStoryMaterialCategoryScope
                       ? backgroundMode === 'specific'
                         ? `其他平台模式下，请先选分类，再在弹窗中从对应分类素材里指定背景；全部素材共 ${backgroundMaterials.length} 张`
                         : `其他平台模式下，随机背景会从全部 ${backgroundMaterials.length} 张素材中选择`
                     : backgroundMode === 'specific'
                       ? detectedStyleCategory && styleMatchedBackgroundMaterials.length > 0
                         ? `当前指定背景图仅显示「${detectedStyleCategory}」分类素材，当前选择已生效`
                         : detectedStyleCategory
                           ? `当前指定背景图会按「${detectedStyleCategory}」分类显示；如果列表为空，说明这个风格下还没有可用背景图`
                           : '当前指定背景图会显示可用背景素材；建议先识别小说风格后再选择'
                       : detectedStyleCategory
                         ? styleMatchedBackgroundMaterials.length > 0
                           ? `当前小说识别为「${detectedStyleCategory}」，随机背景将只从该分类的 ${styleMatchedBackgroundMaterials.length} 张素材里选择`
                           : `当前小说识别为「${detectedStyleCategory}」，但背景库里还没有这个分类的可用素材`
                         : `已载入 ${backgroundMaterials.length} 张背景图，待识别小说风格后再按分类随机匹配`}
                 </p>
                 {backgroundMode === 'random' && (
                   <p className="text-[10px] text-slate-500">
                     {bypassStoryMaterialCategoryScope
                       ? previewRandomBackgroundMaterial
                         ? (
                           <>
                             其他平台模式当前预览命中：
                             <span className="mx-1 text-blue-600">{previewRandomBackgroundMaterial.category || '其他'}</span>
                             {previewRandomBackgroundMaterial.name}
                           </>
                         )
                         : '其他平台模式下会从全部背景素材里随机选择；当前预览使用默认底图。'
                       : previewRandomBackgroundMaterial
                       ? (
                         <>
                           预览当前命中：
                           <span className="mx-1 text-blue-600">{previewRandomBackgroundMaterial.category || '其他'}</span>
                           {previewRandomBackgroundMaterial.name}
                         </>
                       )
                       : '当前预览使用浅色默认底图；识别到风格且对应分类有素材后，才会显示该风格的随机背景。'}
                   </p>
                 )}
               </div>
            </div>

            {/* Adjustment Sliders (Linked to Preview) */}
            <div className="space-y-5">
              <p className="text-[10px] text-slate-500 leading-relaxed px-0.5">
                蓝线＝正文顶裁（线外不显示）；绿线＝首句起始 Y；红线＝底边留白。预览正文已预处理，与后端 textTop / firstLineY / textBottom 一致。
              </p>
              {layoutSliderItems.map((item) => (
                <div key={item.key} className="space-y-2">
                   <div className="flex justify-between items-center px-1">
                     <span className="text-[11px] text-slate-600 font-black">{item.label}</span>
                     <span className="text-[10px] font-mono text-blue-600 font-bold">{item.val}px</span>
                   </div>
                   <div className="flex items-center gap-3">
                     <input 
                       type="range" 
                       className="flex-1 accent-blue-600 h-1.5 bg-slate-100 rounded-lg appearance-none cursor-pointer" 
                       value={Math.min(item.max, Math.max(item.min, item.val))} 
                       min={item.min}
                       max={item.max} 
                       onChange={(e) => item.setter(parseInt(e.target.value, 10))}
                     />
                     <div className="flex items-center border border-slate-200 rounded bg-white shadow-sm overflow-hidden">
                        <button 
                          type="button"
                          onClick={() => item.setter(Math.max(item.min, item.val - 1))}
                          className="px-1.5 text-slate-400 hover:text-blue-600 border-r border-slate-100 bg-slate-50/50"
                        >-</button>
                        <input 
                          type="text" 
                          value={item.val} 
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            if (!isNaN(v)) item.setter(Math.min(item.max, Math.max(item.min, v)));
                          }}
                          className="w-10 text-center text-xs font-bold outline-none py-1 group focus:bg-blue-50/50" 
                        />
                        <button 
                          type="button"
                          onClick={() => item.setter(Math.min(item.max, item.val + 1))}
                          className="px-1.5 text-slate-400 hover:text-blue-600 border-l border-slate-100 bg-slate-50/50"
                        >+</button>
                     </div>
                   </div>
                </div>
              ))}
              <div className="space-y-2">
                <div className="flex justify-between items-center px-1 gap-2">
                  <span className="text-[11px] text-slate-600 font-black shrink-0">内容区域宽度</span>
                  <span className="text-[10px] font-mono text-blue-600 font-bold text-right">
                    {contentWidth}px（rolling_width）
                  </span>
                </div>
                <p className="text-[9px] text-slate-500 leading-snug px-1 -mt-1">
                  折行测算宽 {rollingWrapWidthPx}px（与成片 auto_fit_px 的 wrap_w 一致：列宽 − 字阴影 {NOVEL_VIDEO_ROLLING_SHADOW_OFFSET_X_PX}px − 安全边 {NOVEL_VIDEO_ROLLING_WRAP_SAFETY_PX}px）
                </p>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    className="flex-1 accent-blue-600 h-1.5 bg-slate-100 rounded-lg appearance-none cursor-pointer"
                    value={contentWidth}
                    min={200}
                    max={720}
                    onChange={(e) => setContentWidth(parseInt(e.target.value, 10))}
                  />
                  <div className="flex items-center border border-slate-200 rounded bg-white shadow-sm overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setContentWidth((v) => Math.max(200, v - 1))}
                      className="px-1.5 text-slate-400 hover:text-blue-600 border-r border-slate-100 bg-slate-50/50"
                    >
                      -
                    </button>
                    <input
                      type="text"
                      value={contentWidth}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10);
                        if (!isNaN(v)) setContentWidth(Math.min(720, Math.max(200, v)));
                      }}
                      className="w-10 text-center text-xs font-bold outline-none py-1 group focus:bg-blue-50/50"
                    />
                    <button
                      type="button"
                      onClick={() => setContentWidth((v) => Math.min(720, v + 1))}
                      className="px-1.5 text-slate-400 hover:text-blue-600 border-l border-slate-100 bg-slate-50/50"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex justify-between items-center px-1">
                  <span className="text-[11px] text-slate-600 font-black">滚屏滚动速度</span>
                  <span className="text-[10px] font-mono text-blue-600 font-bold">{scrollSpeed}</span>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    className="flex-1 accent-blue-600 h-1.5 bg-slate-100 rounded-lg appearance-none cursor-pointer"
                    value={scrollSpeed}
                    min={10}
                    max={500}
                    onChange={(e) => setScrollSpeed(parseInt(e.target.value, 10))}
                  />
                  <div className="flex items-center border border-slate-200 rounded bg-white shadow-sm overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setScrollSpeed((v) => Math.max(10, v - 1))}
                      className="px-1.5 text-slate-400 hover:text-blue-600 border-r border-slate-100 bg-slate-50/50"
                    >
                      -
                    </button>
                    <input
                      type="text"
                      value={scrollSpeed}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10);
                        if (!isNaN(v)) setScrollSpeed(Math.min(500, Math.max(10, v)));
                      }}
                      className="w-10 text-center text-xs font-bold outline-none py-1 group focus:bg-blue-50/50"
                    />
                    <button
                      type="button"
                      onClick={() => setScrollSpeed((v) => Math.min(500, v + 1))}
                      className="px-1.5 text-slate-400 hover:text-blue-600 border-l border-slate-100 bg-slate-50/50"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>
              <p className="text-[10px] text-slate-500 leading-relaxed px-0.5">
                当前中间预览会实时按「滚屏滚动速度」联动；数值越大，预览滚动越快，并会按新速度重新开始滚动。
              </p>
            </div>

            {/* Media Extra */}
            <div className="space-y-4 pt-4 border-t border-slate-100">
               <div>
                  <label className="text-[11px] text-slate-500 font-bold block mb-2 uppercase tracking-wide">顶层图库</label>
                  <div className="flex flex-wrap gap-3 mb-2">
                    {[
                      { label: '随机', value: '__random__' as const },
                      { label: '不使用', value: '__none__' as const },
                      { label: '指定', value: '__specific__' as const },
                    ].map((item) => (
                      <label key={item.value} className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="top_layer_mode"
                          checked={
                            item.value === '__random__'
                              ? selectedTopLayerId === undefined
                              : item.value === '__none__'
                                ? selectedTopLayerId === null
                                : typeof selectedTopLayerId === 'string'
                          }
                          onChange={() => {
                            if (item.value === '__random__') {
                              setSelectedTopLayerId(undefined);
                              return;
                            }
                            if (item.value === '__none__') {
                              setSelectedTopLayerId(null);
                              return;
                            }
                            setSelectedTopLayerId(topLayerMaterials[0]?.id ?? null);
                          }}
                          className="w-3.5 h-3.5 accent-blue-600"
                        />
                        <span className="text-[11px] font-bold text-slate-600">{item.label}</span>
                      </label>
                    ))}
                  </div>
                  <select
                    value={typeof selectedTopLayerId === 'string' ? selectedTopLayerId : '__random__'}
                    onChange={(e) => setSelectedTopLayerId(e.target.value === '__random__' ? undefined : e.target.value)}
                    disabled={typeof selectedTopLayerId !== 'string'}
                    className="w-full px-3 py-1.5 rounded border border-slate-200 text-xs outline-none bg-slate-50 disabled:opacity-60"
                  >
                    <option value="__random__">随机命中顶层图</option>
                    {topLayerMaterials.map((material) => (
                      <option key={material.id} value={material.id}>
                        {material.name}
                      </option>
                    ))}
                  </select>
                  {selectedTopLayerMaterial && !selectedTopLayerMaterial.url && (
                    <p className="mt-1.5 text-[10px] text-amber-600">该素材无 URL，中间预览无法叠加</p>
                  )}
                  <p className="mt-1.5 text-[10px] text-slate-400 font-medium leading-relaxed">
                    {topLayerMaterials.length > 0
                      ? selectedTopLayerId === undefined
                        ? '当前默认随机命中顶层图；若不想使用，可切到“不使用”。'
                        : selectedTopLayerId === null
                          ? '当前不使用顶层图。'
                          : '选中后仅叠压在中间 9:16 预览上（底图与正文之间为滚动字，其上是顶层；右侧不再出小图）。'
                      : '顶层图库暂无可用素材'}
                  </p>
                  {selectedTopLayerMaterial && (
                    <p className="text-[10px] text-slate-500 truncate" title={selectedTopLayerMaterial.name}>
                      当前：{selectedTopLayerMaterial.name}
                    </p>
                  )}
               </div>

               <div>
                  <label className="text-[11px] text-slate-500 font-bold block mb-2 uppercase tracking-wide">尾帧视频</label>
                  <div className="flex flex-wrap gap-3 mb-2">
                    {[
                      { label: '随机', value: '__random__' as const },
                      { label: '不使用', value: '__none__' as const },
                      { label: '指定', value: '__specific__' as const },
                    ].map((item) => (
                      <label key={item.value} className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="end_frame_mode"
                          checked={
                            item.value === '__random__'
                              ? selectedEndFrameId === undefined
                              : item.value === '__none__'
                                ? selectedEndFrameId === null
                                : typeof selectedEndFrameId === 'string'
                          }
                          onChange={() => {
                            if (item.value === '__random__') {
                              setSelectedEndFrameId(undefined);
                              return;
                            }
                            if (item.value === '__none__') {
                              setSelectedEndFrameId(null);
                              return;
                            }
                            setSelectedEndFrameId(endFrameMaterials[0]?.id ?? null);
                          }}
                          className="w-3.5 h-3.5 accent-blue-600"
                        />
                        <span className="text-[11px] font-bold text-slate-600">{item.label}</span>
                      </label>
                    ))}
                  </div>
                  <select
                    value={typeof selectedEndFrameId === 'string' ? selectedEndFrameId : '__random__'}
                    onChange={(e) => setSelectedEndFrameId(e.target.value === '__random__' ? undefined : e.target.value)}
                    disabled={typeof selectedEndFrameId !== 'string'}
                    className="w-full px-3 py-1.5 rounded border border-slate-200 text-xs outline-none bg-slate-50 disabled:opacity-60"
                  >
                    <option value="__random__">随机命中尾帧视频</option>
                    {endFrameMaterials.map((material) => (
                      <option key={material.id} value={material.id}>
                        {material.name}
                      </option>
                    ))}
                  </select>
                  {selectedEndFrameMaterial ? (
                    <div className="mt-2 space-y-1.5 rounded border border-slate-200 bg-slate-50/80 p-2">
                      <p className="text-[10px] text-slate-800 font-medium leading-snug">{selectedEndFrameMaterial.name}</p>
                      {selectedEndFrameMaterial.url ? (
                        <div className="space-y-1">
                          <p className="text-[10px] font-bold text-slate-500">预览</p>
                          <div className="overflow-hidden rounded border border-slate-200 bg-black/90">
                            <video
                              key={selectedEndFrameMaterial.id}
                              className="max-h-44 w-full object-contain"
                              controls
                              controlsList="nodownload"
                              src={selectedEndFrameMaterial.url}
                              preload="metadata"
                              playsInline
                            />
                          </div>
                        </div>
                      ) : (
                        <p className="text-[10px] text-amber-600">该素材无 URL，无法预览</p>
                      )}
                    </div>
                  ) : (
                    <p className="mt-1 text-[10px] text-slate-400 font-medium">
                      {endFrameMaterials.length > 0
                        ? selectedEndFrameId === undefined
                          ? '当前默认随机命中尾帧视频；若不想拼接，可切到“不使用”。'
                          : selectedEndFrameId === null
                            ? '当前不拼接尾帧视频。'
                            : '选择上方项后可在此预播尾帧与详情'
                        : '尾帧视频库暂无可用素材'}
                    </p>
                  )}
               </div>

               <div>
                  <label className="text-[11px] text-slate-500 font-bold block mb-2 uppercase tracking-wide">音频 BGM</label>
                  <div className="flex flex-wrap gap-3 mb-2">
                    {[
                      { label: '随机', value: 'random' as const },
                      { label: '指定音乐', value: 'specific' as const },
                    ].map((item) => (
                      <label key={item.value} className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="radio"
                          name="bgm_mode"
                          checked={bgmMode === item.value}
                          onChange={() => setBgmMode(item.value)}
                          className="w-3.5 h-3.5 accent-blue-600"
                        />
                        <span className="text-[11px] font-bold text-slate-600">{item.label}</span>
                      </label>
                    ))}
                  </div>
                  {bgmMode === 'specific' && (
                    <div className="space-y-2">
                      {bypassStoryMaterialCategoryScope ? (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <select
                              value={otherPlatformBgmCategory}
                              onChange={(e) => {
                                const nextCategory = e.target.value;
                                setOtherPlatformBgmCategory(nextCategory);
                                if (selectedBgmMaterial && getMaterialCategoryLabel(selectedBgmMaterial) !== nextCategory) {
                                  setSelectedBgmId(null);
                                }
                              }}
                              className="flex-1 px-3 py-1.5 rounded border border-slate-200 text-xs outline-none bg-slate-50"
                            >
                              {bgmCategories.length === 0 ? (
                                <option value="">暂无分类</option>
                              ) : (
                                bgmCategories.map((category) => (
                                  <option key={category} value={category}>
                                    {category}
                                  </option>
                                ))
                              )}
                            </select>
                            <button
                              type="button"
                              onClick={() => setOtherPlatformMaterialPicker('bgm')}
                              disabled={otherPlatformBgmMaterials.length === 0}
                              className="px-3 py-1.5 rounded bg-blue-600 text-white text-[10px] font-bold hover:bg-blue-700 disabled:opacity-60"
                            >
                              弹窗选素材
                            </button>
                          </div>
                          <p className="text-[10px] text-slate-500">
                            {selectedBgmMaterial
                              ? `当前已选：${getMaterialCategoryLabel(selectedBgmMaterial)} / ${selectedBgmMaterial.name}`
                              : otherPlatformBgmCategory
                                ? `当前分类「${otherPlatformBgmCategory}」下有 ${otherPlatformBgmMaterials.length} 首 BGM，请从弹窗里选 1 首`
                                : '请先选择一个 BGM 分类'}
                          </p>
                        </div>
                      ) : (
                        <select
                          value={selectedBgmId ?? '__none__'}
                          onChange={(e) => setSelectedBgmId(e.target.value === '__none__' ? null : e.target.value)}
                          className="w-full px-3 py-1.5 rounded border border-slate-200 text-xs outline-none bg-slate-50"
                        >
                          <option value="__none__">请选择音乐（按分类分组）</option>
                          {scopedBgmMaterialsByCategory.map(([category, items]) => (
                            <optgroup key={category} label={category}>
                              {items.map((material) => (
                                <option key={material.id} value={material.id}>
                                  {material.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      )}
                      {selectedBgmMaterial && (
                        <p className="text-[10px] text-slate-600 font-medium">
                          分类：<span className="text-blue-600">{getMaterialCategoryLabel(selectedBgmMaterial)}</span>
                          <span className="text-slate-300 mx-1">·</span>
                          {selectedBgmMaterial.name}
                        </p>
                      )}
                      {selectedBgmMaterial?.url ? (
                        <div className="rounded border border-slate-200 bg-slate-50/80 p-2">
                          <p className="text-[10px] font-bold text-slate-500 mb-1.5">试听</p>
                          <audio
                            key={selectedBgmMaterial.id}
                            className="h-9 w-full max-w-full"
                            controls
                            controlsList="nodownload"
                            src={selectedBgmMaterial.url}
                            preload="metadata"
                          />
                        </div>
                      ) : (
                        <p className="text-[10px] text-slate-400">选择音乐后可在此预听</p>
                      )}
                    </div>
                  )}
                  <p className="mt-1 text-[10px] text-slate-400 font-medium">
                    {materialsError
                      ? `音频素材读取失败：${materialsError}`
                      : bgmMaterials.length > 0
                        ? bypassStoryMaterialCategoryScope
                          ? bgmMode === 'random'
                            ? `其他平台模式下，随机 BGM 会从全部 ${bgmMaterials.length} 首音频里选择`
                            : `其他平台模式下，请先选分类，再在弹窗中从对应分类素材里指定 BGM；全部音频共 ${bgmMaterials.length} 首`
                          : bgmMode === 'random'
                            ? detectedStyleCategory
                              ? styleMatchedBgmMaterials.length > 0
                                ? `当前小说识别为「${detectedStyleCategory}」，随机 BGM 将只从该分类的 ${styleMatchedBgmMaterials.length} 首音频里选择`
                                : `当前小说识别为「${detectedStyleCategory}」，但音频库里还没有这个分类的可用 BGM`
                              : `音频库内 ${bgmMaterials.length} 首 · ${bgmMaterialsByCategory.length} 个分类，待识别小说风格后再按分类随机匹配`
                            : detectedStyleCategory && styleMatchedBgmMaterials.length > 0
                              ? `当前指定音乐仅显示「${detectedStyleCategory}」分类下的 ${styleMatchedBgmMaterials.length} 首音频`
                              : `音频库内 ${bgmMaterials.length} 首 · ${bgmMaterialsByCategory.length} 个分类（子文件夹名即分类）`
                      : materials.length > 0
                        ? `素材接口已返回 ${materials.length} 条素材，但前端没有识别到可用 BGM；已按文件路径和音频扩展名兜底识别，建议刷新页面后再试`
                        : '音频库暂无 BGM 文件，请放入「素材库/背景音乐」'}
                  </p>
               </div>
            </div>
          </div>
        </div>
      </div>

      {/* Footer Submission Bar */}
      <div className="mt-4 pt-4 border-t border-slate-200 flex flex-col gap-3">
        <p className="text-[10px] text-slate-500 leading-relaxed px-0.5">
          入队规则：{initialData?.fromLibrary
            ? '从小说库进入本页 → 默认可做前 2 个成片子任务（对应书库正文前序任务号）。'
            : '本页直接制作 → 默认仅 1 个成片子任务（适合单章试做）；从小说库点「制作」再进本页则为 2 个。'}
          成片仍按书库内 .txt 拆分，与右侧富文本无关。
        </p>
        <div className="flex items-center justify-between">
           <div className="flex items-center gap-6">
              <span className="text-xs font-bold text-slate-700">生成时机任务链:</span>
              <div className="flex items-center gap-8">
                {['立即生成', '指定时间'].map(timeMode => (
                  <label key={timeMode} className="flex items-center gap-2 cursor-pointer group">
                    <input 
                      type="radio" 
                      name="startTime" 
                      checked={(timeMode === '立即生成' && startTime === '立即生成') || (timeMode === '指定时间' && startTime === '指定时间生成')}
                      onChange={() => setStartTime(timeMode === '立即生成' ? '立即生成' : '指定时间生成')}
                      className="w-4 h-4 accent-blue-600" 
                    />
                    <span className={`text-xs font-bold transition-colors ${startTime === (timeMode === '立即生成' ? '立即生成' : '指定时间生成') ? 'text-blue-600' : 'text-slate-500'}`}>
                      {timeMode}
                    </span>
                  </label>
                ))}
                <div className="relative group">
                   <Calendar className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 group-focus-within:text-blue-500 transition-colors" size={14} />
                   <input 
                    type="text" 
                    defaultValue="2026-04-20 14:54:14" 
                    className="pl-8 pr-3 py-1.5 rounded border border-slate-200 text-xs font-mono font-bold bg-white focus:border-blue-300 outline-none w-52 transition-all shadow-sm" 
                   />
                </div>
              </div>
           </div>
           
           <div className="flex items-center gap-3">
              <button className="px-8 py-2 bg-slate-100 text-slate-600 rounded font-bold text-sm hover:bg-slate-200 transition-all">取消</button>
              <button 
                onClick={handleCreateTask}
                disabled={isSubmitting}
                className="px-10 py-2 bg-blue-600 text-white rounded font-bold text-sm hover:bg-blue-700 shadow-xl shadow-blue-500/20 transition-all active:scale-95 disabled:opacity-60"
              >
                {isSubmitting ? '正在提交...' : '创建任务'}
              </button>
           </div>
        </div>
        {taskMessage && (
          <p className={`text-[10px] font-bold px-3 py-1.5 rounded inline-block w-fit ${
            taskMessage.includes('失败') ? 'text-rose-600 bg-rose-50' : 'text-emerald-600 bg-emerald-50'
          }`}>
            {taskMessage}
          </p>
        )}
        <p className="text-[10px] text-rose-500 font-bold bg-rose-50/50 px-3 py-1.5 rounded inline-block w-fit">* 推荐闲时生成(夜晚/周末),享受优先排队通道并不占用核心生产算力</p>
      </div>

      {otherPlatformMaterialPicker && (
        <div
          className="fixed inset-0 z-[101] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="other-platform-material-picker-title"
          onClick={() => setOtherPlatformMaterialPicker(null)}
        >
          <div
            className="w-full rounded-2xl border border-slate-200 bg-white shadow-2xl"
            style={{ maxWidth: 'min(96vw, 1680px)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 id="other-platform-material-picker-title" className="text-sm font-bold text-slate-800">
                  选择{pickerTitle}素材
                </h3>
                <p className="mt-1 text-[11px] text-slate-500">
                  先定分类，再从当前分类的 {pickerMaterials.length} 条素材里选择具体{pickerTitle}。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOtherPlatformMaterialPicker(null)}
                className="rounded-full border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-700"
                aria-label="关闭素材选择弹窗"
              >
                <X size={16} />
              </button>
            </div>
            <div className="border-b border-slate-100 px-5 py-3">
              <div className="flex flex-wrap gap-2">
                {pickerCategories.map((category) => {
                  const active = category === pickerSelectedCategory;
                  return (
                    <button
                      key={category}
                      type="button"
                      onClick={() => {
                        if (pickerKind === 'background') {
                          setOtherPlatformBackgroundCategory(category);
                          setSelectedBackgroundId(null);
                          return;
                        }
                        setOtherPlatformBgmCategory(category);
                        setSelectedBgmId(null);
                      }}
                      className={`rounded-full px-3 py-1 text-[11px] font-bold transition ${
                        active
                          ? 'bg-blue-600 text-white shadow-sm'
                          : 'border border-slate-200 bg-white text-slate-600 hover:border-blue-200 hover:text-blue-600'
                      }`}
                    >
                      {category}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="max-h-[68vh] overflow-y-auto px-5 py-4">
              {pickerMaterials.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center text-[12px] text-slate-500">
                  当前分类下还没有可选的{pickerTitle}素材。
                </div>
              ) : pickerKind === 'background' ? (
                <div
                  className="grid gap-2"
                  style={{ gridTemplateColumns: 'repeat(8, minmax(0, 1fr))' }}
                >
                  {pickerMaterials.map((material) => {
                    const active = pickerSelectedId === material.id;
                    return (
                      <button
                        key={material.id}
                        type="button"
                        onClick={() => {
                          setSelectedBackgroundId(material.id);
                          setOtherPlatformMaterialPicker(null);
                        }}
                        className={`overflow-hidden rounded-xl border text-left transition ${
                          active
                            ? 'border-blue-500 ring-2 ring-blue-200'
                            : 'border-slate-200 hover:border-blue-300 hover:shadow-md'
                        }`}
                      >
                        <div
                          className="bg-slate-100"
                          style={{ aspectRatio: '9 / 14' }}
                        >
                          {material.thumbnail || material.url ? (
                            <img
                              src={material.thumbnail || material.url}
                              alt={material.name}
                              className="h-full w-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center text-[12px] font-bold text-slate-400">
                              无预览
                            </div>
                          )}
                        </div>
                        <div className="space-y-0.5 px-2 py-2">
                          <p className="truncate text-[9px] font-bold text-blue-600">{getMaterialCategoryLabel(material)}</p>
                          <p className="line-clamp-2 text-[10px] font-bold text-slate-800" title={material.name}>
                            {material.name}
                          </p>
                          <p className="text-[9px] text-slate-400">
                            {active ? '当前已选，点击可直接确认' : '点击选择这张背景图'}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-3">
                  {pickerMaterials.map((material) => {
                    const active = pickerSelectedId === material.id;
                    return (
                      <div
                        key={material.id}
                        className={`rounded-2xl border px-4 py-3 transition ${
                          active
                            ? 'border-blue-500 bg-blue-50/60 ring-2 ring-blue-200'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                          <div className="min-w-0">
                            <p className="text-[10px] font-bold text-blue-600">{getMaterialCategoryLabel(material)}</p>
                            <p className="truncate text-[12px] font-bold text-slate-800" title={material.name}>
                              {material.name}
                            </p>
                          </div>
                          <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
                            {material.url ? (
                              <audio
                                className="h-9 w-full max-w-full lg:w-72"
                                controls
                                controlsList="nodownload"
                                src={material.url}
                                preload="metadata"
                              />
                            ) : (
                              <p className="text-[10px] text-amber-600">该素材无音频预览</p>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedBgmId(material.id);
                                setOtherPlatformMaterialPicker(null);
                              }}
                              className={`rounded-lg px-3 py-2 text-[11px] font-bold transition ${
                                active
                                  ? 'bg-blue-600 text-white'
                                  : 'border border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:text-blue-600'
                              }`}
                            >
                              {active ? '已选中' : '选择这首 BGM'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {isTemplateModalOpen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="save-batch-template-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-2xl">
            <h3 id="save-batch-template-title" className="text-sm font-bold text-slate-800 mb-2">
              保存为批量模版
            </h3>
            <p className="text-[11px] text-slate-600 leading-relaxed mb-3">
              会保存当前视频制作的版式参数，例如文字大小、滚屏速度、正文区域和上下边界。小说正文、背景图、BGM 等素材不会被固定死，后续批量生产时仍可随机或按当页设置选择。
            </p>
            <label className="text-[11px] font-bold text-slate-500 mb-1.5 block">模板名称</label>
            <input
              type="text"
              value={batchTemplateName}
              onChange={(e) => setBatchTemplateName(e.target.value)}
              placeholder="例如：女频滚屏标准版"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-violet-500/20"
            />
            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[10px] text-slate-500 leading-relaxed">
              保存内容：字体大小 {fontSizePx}px、行间距 {lineSpacingPx}px、滚屏速度 {scrollSpeed}、正文列宽（rolling_width）{contentWidth}px、折行宽（wrap_w）约 {rollingWrapWidthPx}px、蓝线 {headerHeight}px、绿线 {scrollStart}px、红线 {footerHeight}px。
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50"
                onClick={() => {
                  if (isSavingBatchTemplate) return;
                  setIsTemplateModalOpen(false);
                }}
              >
                取消
              </button>
              <button
                type="button"
                disabled={!batchTemplateName.trim() || isSavingBatchTemplate}
                className="px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 disabled:opacity-60"
                onClick={handleSaveBatchTemplate}
              >
                {isSavingBatchTemplate ? '保存中...' : '保存模板'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
