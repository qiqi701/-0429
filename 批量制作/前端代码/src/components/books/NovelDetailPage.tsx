import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, BookOpen, User, Tag, Calendar, FileText, Library, Clapperboard, Scissors } from 'lucide-react';
import { api, formatAiChapterSplitRequestError, normalizeVideoTaskEnqueueResult } from '../../services/api';
import type { ProductionTask } from '../../types';
import { clearNovelContentCache, saveNovelContentCache } from '../../utils/novelContentCache';
import {
  novelBackendHtmlToDisplayPlain,
  splitNovelContentByChapters,
  extractChapterNumbersForProduction,
  parseChapterNoFromSectionTitle,
} from '../../utils/novelChapters';
import { resolveFictionDisplayCategory } from '../../utils/fictionCategory';

function normalizeChapterNos(values: number[]): number[] {
  return Array.from(
    new Set(
      values
        .map((value) => Math.floor(Number(value)))
        .filter((value) => Number.isFinite(value) && value >= 1),
    ),
  ).sort((a, b) => a - b);
}

function formatNovelSource(s: unknown): string {
  if (s === 'Fanqie') return '番茄';
  if (s === 'QiMao') return '七猫';
  if (s === 'JiuZhou') return '九州';
  if (s === 'Local') return '其他平台 / 手动导入';
  if (typeof s === 'string' && s.trim()) return s;
  return '未知';
}

function platformForProduce(source: unknown): string {
  if (source === 'QiMao') return '七猫';
  if (source === 'Fanqie') return '番茄';
  return '其他';
}

const PRODUCE_LINK_UNAVAILABLE =
  '无法打开「制作视频」：当前页面未接入主应用。请在本机「批量制作/前端代码」目录执行 npm run dev，用浏览器打开提示的地址（勿直接双击打开过期的 dist 文件）。';

async function copyPlainToClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } finally {
      document.body.removeChild(ta);
    }
  }
}

interface NovelDetailPageProps {
  bookId: string;
  title: string;
  onGoToProduce?: (data: {
    bookName: string;
    bookId: string;
    platform: string;
    styleCategory?: string;
    rawCategoryText?: string;
    selectedChapterNos?: number[];
  }) => void;
}

interface ChapterPreprocessSummary {
  sectionCount: number;
  chapterNos: number[];
  plainTextLength: number;
  sidecarFile: string;
  generatedAt: string;
  sectionSummaries: Array<{
    index: number;
    title: string;
    chapterNo: number | null;
    charCount: number;
  }>;
}

interface ChapterDetailPayload {
  version: 1;
  sourceFile: string;
  sourceMtimeMs: number;
  sourceSize: number;
  plainTextLength: number;
  sectionCount: number;
  chapterNos: number[];
  generatedAt: string;
  sections: Array<{
    index: number;
    title: string;
    chapterNo: number | null;
    body: string;
    charCount: number;
  }>;
}

interface RewriteInfo {
  templateId: string;
  templateName: string;
  createdAt: string;
  updatedAt: string;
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
      return `AI 切章执行中：正在处理第 ${chunkStart[1]}/${chunkStart[2]} 块。完成后会自动刷新章节与章号。`;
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
  return 'AI 切章执行中。完成后会自动刷新章节与章号。';
}

export default function NovelDetailPage({ bookId, title, onGoToProduce }: NovelDetailPageProps) {
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bookInfo, setBookInfo] = useState<any>(null);
  const [copySuccessVisible, setCopySuccessVisible] = useState(false);
  const copySuccessTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [availableChapterNos, setAvailableChapterNos] = useState<number[]>([]);
  const [selectedChapterNos, setSelectedChapterNos] = useState<number[]>([]);
  const [chapterOptionsMessage, setChapterOptionsMessage] = useState<string | null>(null);
  const [contentReloadKey, setContentReloadKey] = useState(0);
  const [aiChapterSplitBusy, setAiChapterSplitBusy] = useState(false);
  const [aiChapterSplitMessage, setAiChapterSplitMessage] = useState<string | null>(null);
  const [aiChapterTaskId, setAiChapterTaskId] = useState<string | null>(null);
  const [chapterPreprocess, setChapterPreprocess] = useState<ChapterPreprocessSummary | null>(null);
  const [chapterDetail, setChapterDetail] = useState<ChapterDetailPayload | null>(null);
  const [contentSource, setContentSource] = useState<'original' | 'rewrite'>('original');
  const [rewriteInfo, setRewriteInfo] = useState<RewriteInfo | null>(null);
  const [rewriteEditorOpen, setRewriteEditorOpen] = useState(false);
  const [rewriteEditorValue, setRewriteEditorValue] = useState('');
  const [rewriteEditorLoading, setRewriteEditorLoading] = useState(false);
  const [rewriteEditorSaving, setRewriteEditorSaving] = useState(false);
  const [rewriteEditorMessage, setRewriteEditorMessage] = useState<string | null>(null);

  const showCopySuccess = useCallback(() => {
    if (copySuccessTimer.current) {
      clearTimeout(copySuccessTimer.current);
    }
    setCopySuccessVisible(true);
    copySuccessTimer.current = setTimeout(() => {
      setCopySuccessVisible(false);
      copySuccessTimer.current = null;
    }, 2000);
  }, []);

  React.useEffect(
    () => () => {
      if (copySuccessTimer.current) clearTimeout(copySuccessTimer.current);
    },
    [],
  );

  const displayShelfDate = (book: any) => {
    const match = String(book?.onShelfTime || book?.firstSeen || '').match(/(\d{4}-\d{2}-\d{2})/);
    return match?.[1] || '-';
  };

  const buildFullPageCopyText = useCallback(
    (bodyForUser: string) => {
      const parts: string[] = [];
      parts.push(`《${title}》`, `图书编号：${bookId}`);
      if (bookInfo) {
        parts.push(
          `作者：${bookInfo.author || '未知作者'}`,
          `来源：${formatNovelSource(bookInfo.source)}`,
          `分类：${bookInfo.categoryText || '-'}`,
          `上架：${displayShelfDate(bookInfo)}`,
          `字数：${Number(bookInfo.wordCount || 0).toFixed(0)}`,
        );
      } else {
        parts.push('来源：未关联小说库记录');
      }
      parts.push('', '---', '（以下为阅读版正文，已去标签；与书库中原始文件格式可能不同）', '---', '', bodyForUser);
      return parts.join('\n');
    },
    [bookId, title, bookInfo],
  );

  const handleCopyFullPage = useCallback(
    async (bodyForUser: string) => {
      const text = buildFullPageCopyText(bodyForUser);
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
        } finally {
          document.body.removeChild(ta);
        }
      }
      showCopySuccess();
    },
    [buildFullPageCopyText, showCopySuccess],
  );

  useEffect(() => {
    let isCancelled = false;

    const loadNovel = async () => {
      setLoading(true);
      setError(null);
      setChapterPreprocess(null);
      setChapterDetail(null);
      setRewriteEditorMessage(null);
      try {
        const result = await api.getNovelContent(bookId);
        if (isCancelled) return;
        const fromApi = (result as { chapterNos?: number[] }).chapterNos;
        const chapterNos =
          Array.isArray(fromApi) && fromApi.length > 0 ? fromApi : extractChapterNumbersForProduction(result.content);
        saveNovelContentCache({ ...result, chapterNos }, bookId);
        setContent(result.content);
        setContentSource(result.contentSource === 'rewrite' ? 'rewrite' : 'original');
        setRewriteInfo((result.rewriteInfo as RewriteInfo | null) ?? null);
        setChapterPreprocess((result.chapterPreprocess as ChapterPreprocessSummary | null) ?? null);
        setAvailableChapterNos(chapterNos);
        const def = chapterNos.slice(0, Math.min(2, chapterNos.length));
        setSelectedChapterNos(def);
        if (chapterNos.length > 0) {
          setChapterOptionsMessage(
            `默认勾选${def.map((no) => `第${String(no).padStart(2, '0')}章`).join('、')}；多勾几章，即可多生产几章。`,
          );
        } else {
          setChapterOptionsMessage(null);
        }
        if (result.chapterPreprocess) {
          try {
            const detail = await api.getNovelChaptersDetail(bookId);
            if (!isCancelled) {
              setChapterDetail(detail as ChapterDetailPayload);
            }
          } catch {
            if (!isCancelled) {
              setChapterDetail(null);
            }
          }
        }
        if (result.rewriteInfo) {
          setRewriteEditorLoading(true);
          try {
            const rewriteDetail = await api.getNovelRewriteContent(bookId);
            if (!isCancelled) {
              setRewriteEditorValue(rewriteDetail.content);
            }
          } catch {
            if (!isCancelled) {
              setRewriteEditorValue('');
            }
          } finally {
            if (!isCancelled) {
              setRewriteEditorLoading(false);
            }
          }
        } else {
          setRewriteEditorValue('');
          setRewriteEditorLoading(false);
        }
      } catch (err: any) {
        if (isCancelled) return;
        setError('加载失败：' + (err?.message || '未知错误'));
        setAvailableChapterNos([]);
        setSelectedChapterNos([]);
        setChapterOptionsMessage(null);
        setChapterPreprocess(null);
        setChapterDetail(null);
        setContentSource('original');
        setRewriteInfo(null);
        setRewriteEditorValue('');
        setRewriteEditorLoading(false);
      } finally {
        if (!isCancelled) {
          setLoading(false);
        }
      }
    };

    void loadNovel();
    void api.getNovelLibraryBooks({})
      .then((books) => {
        if (isCancelled) return;
        const book = books.find((b: any) => b.id === bookId || b.sourceBookId === bookId);
        if (book) setBookInfo(book);
      })
      .catch(() => {});

    return () => {
      isCancelled = true;
    };
  }, [bookId, contentReloadKey]);

  const handleSaveRewriteContent = useCallback(async () => {
    if (!rewriteInfo) return;
    if (!rewriteEditorValue.trim()) {
      setRewriteEditorMessage('改写版正文不能为空。');
      return;
    }
    setRewriteEditorSaving(true);
    setRewriteEditorMessage(null);
    try {
      const result = await api.saveNovelRewriteContent(bookId, rewriteEditorValue);
      setRewriteInfo({
        templateId: result.meta.templateId,
        templateName: result.meta.templateName,
        createdAt: result.meta.createdAt,
        updatedAt: result.meta.updatedAt,
      });
      setRewriteEditorMessage(`改写版正文已保存 · ${result.meta.updatedAt}`);
      setContentReloadKey((prev) => prev + 1);
    } catch (error) {
      setRewriteEditorMessage(error instanceof Error ? error.message : '保存 AI 改写版正文失败');
    } finally {
      setRewriteEditorSaving(false);
    }
  }, [bookId, rewriteEditorValue, rewriteInfo]);

  const displayPlain = useMemo(() => novelBackendHtmlToDisplayPlain(content), [content]);
  const bodyChapters = useMemo(() => splitNovelContentByChapters(displayPlain), [displayPlain]);
  const displaySections = useMemo(
    () =>
      chapterDetail?.sections?.length
        ? chapterDetail.sections.map((section) => ({
            title: section.title,
            body: section.body,
          }))
        : bodyChapters,
    [bodyChapters, chapterDetail],
  );
  const copyBodyText = useMemo(() => {
    if (displaySections.length === 0) return displayPlain;
    if (displaySections.length === 1 && displaySections[0].title === '全文') {
      return displaySections[0].body;
    }
    return displaySections
      .map((s) => `${s.title}\n\n${s.body}`.trim())
      .join('\n\n\n\n');
  }, [displayPlain, displaySections]);

  const chapterStats = useMemo(() => {
    const generatedAt = chapterDetail?.generatedAt || chapterPreprocess?.generatedAt || '';
    const plainTextLength = chapterDetail?.plainTextLength || chapterPreprocess?.plainTextLength || displayPlain.length;
    const sectionCount = chapterDetail?.sectionCount || chapterPreprocess?.sectionCount || displaySections.length;
    const chapterNos = chapterDetail?.chapterNos || chapterPreprocess?.chapterNos || availableChapterNos;
    return {
      generatedAt,
      plainTextLength,
      sectionCount,
      chapterNos,
    };
  }, [availableChapterNos, chapterDetail, chapterPreprocess, displayPlain.length, displaySections.length]);

  const chapterSummaryItems = useMemo(() => {
    if (chapterDetail?.sections?.length) {
      return chapterDetail.sections.slice(0, 8).map((section) => ({
        key: `detail-${section.index}`,
        title: section.title,
        charCount: section.charCount,
      }));
    }
    if (chapterPreprocess?.sectionSummaries?.length) {
      return chapterPreprocess.sectionSummaries.slice(0, 8).map((section) => ({
        key: `summary-${section.index}`,
        title: section.title,
        charCount: section.charCount,
      }));
    }
    return [];
  }, [chapterDetail, chapterPreprocess]);

  const chapterSplitLooksSuspicious = useMemo(() => {
    return chapterStats.plainTextLength >= 10000 && chapterStats.sectionCount <= 1;
  }, [chapterStats.plainTextLength, chapterStats.sectionCount]);

  useEffect(() => {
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
          setAiChapterSplitMessage('AI 切章已排队，等待执行。可以先继续浏览其他内容。');
          return;
        }

        if (task.status === 'Rendering') {
          setAiChapterSplitBusy(true);
          setAiChapterSplitMessage(describeAiChapterTaskProgress(task));
          return;
        }

        if (task.status === 'Completed') {
          clearNovelContentCache({ bookId: String(bookId || '').trim(), title: String(title || '').trim() });
          setContentReloadKey((k) => k + 1);
          setAiChapterSplitBusy(false);
          setAiChapterTaskId(null);
          setAiChapterSplitMessage('AI 切章已完成，章节与正文正在自动刷新。');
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
  }, [aiChapterTaskId, bookId, title]);

  const handleCopyOneChapter = useCallback(
    async (_id: string, ch: { title: string; body: string }) => {
      const t = `${ch.title}\n\n${ch.body}`.trim();
      await copyPlainToClipboard(t);
      showCopySuccess();
    },
    [showCopySuccess],
  );

  const handleGoToProduceClick = useCallback(() => {
    if (!onGoToProduce) {
      window.alert(PRODUCE_LINK_UNAVAILABLE);
      return;
    }
    const displayCat = bookInfo
      ? resolveFictionDisplayCategory(
          String(bookInfo.categoryText || ''),
          String(bookInfo.name || title || ''),
        )
      : '其他';
    onGoToProduce({
      bookName: title,
      bookId,
      platform: bookInfo ? platformForProduce(bookInfo.source) : '番茄',
      styleCategory: displayCat !== '其他' ? displayCat : undefined,
      rawCategoryText: String(bookInfo?.categoryText || ''),
      selectedChapterNos:
        selectedChapterNos.length > 0 ? normalizeChapterNos(selectedChapterNos) : undefined,
    });
  }, [bookInfo, bookId, onGoToProduce, selectedChapterNos, title]);

  const handleProduceVideoForSection = useCallback(
    (sectionTitle: string, sectionIndex: number) => {
      if (!onGoToProduce) {
        window.alert(PRODUCE_LINK_UNAVAILABLE);
        return;
      }
      let n = parseChapterNoFromSectionTitle(sectionTitle);
      if (n == null && availableChapterNos.length > sectionIndex) {
        n = availableChapterNos[sectionIndex];
      }
      if (n == null) {
        window.alert(
          '未能从本段标题识别章号。请使用上方「制作章节」中列出的第××章标签勾选，再点「制作视频」。',
        );
        return;
      }
      const displayCat = bookInfo
        ? resolveFictionDisplayCategory(
            String(bookInfo.categoryText || ''),
            String(bookInfo.name || title || ''),
          )
        : '其他';
      onGoToProduce({
        bookName: title,
        bookId,
        platform: bookInfo ? platformForProduce(bookInfo.source) : '番茄',
        styleCategory: displayCat !== '其他' ? displayCat : undefined,
        rawCategoryText: String(bookInfo?.categoryText || ''),
        selectedChapterNos: [n],
      });
    },
    [
      availableChapterNos,
      bookId,
      bookInfo,
      onGoToProduce,
      title,
    ],
  );

  const handleAiChapterSplit = useCallback(async () => {
    const id = String(bookId || '').trim();
    if (!id) {
      setAiChapterSplitMessage('当前缺少图书编号，无法 AI 切章。');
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
          : 'AI 切章任务已进入后台队列。完成后会自动刷新章节与章号。',
      );
    } catch (e) {
      setAiChapterTaskId(null);
      setAiChapterSplitMessage(formatAiChapterSplitRequestError(e));
      setAiChapterSplitBusy(false);
    }
  }, [bookId, title]);

  return (
    <div className="relative max-w-4xl mx-auto">
      {copySuccessVisible && (
        <div
          className="fixed bottom-6 left-1/2 z-[100] -translate-x-1/2 rounded-md bg-slate-800/95 px-3 py-2 text-sm text-white shadow-lg pointer-events-none"
          role="status"
        >
          复制成功
        </div>
      )}

      <div className="flex items-center gap-4 mb-6">
        <button
          type="button"
          onClick={() => window.history.back()}
          className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-all flex-shrink-0"
        >
          <ArrowLeft size={20} />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold text-slate-800 truncate">{title}</h1>
          <p className="text-sm text-slate-500 font-mono mt-0.5 break-all" title={bookId}>
            图书编号：{bookId}
          </p>
        </div>
        <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2">
          {rewriteInfo && (
            <button
              type="button"
              onClick={() => setRewriteEditorOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-white px-3.5 py-2 text-xs font-bold text-violet-700 shadow-sm hover:bg-violet-50"
            >
              {rewriteEditorOpen ? '收起改写编辑' : '编辑改写版'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleAiChapterSplit()}
            disabled={loading || aiChapterSplitBusy || !String(bookId).trim()}
            title="对小说库中该书 txt 做 AI 切章并生成章节 sidecar（与制作视频页能力相同）"
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3.5 py-2 text-xs font-bold text-violet-800 shadow-sm hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Scissors size={14} className="shrink-0" />
            {aiChapterSplitBusy ? 'AI切章中…' : 'AI切章'}
          </button>
          <button
            type="button"
            onClick={handleGoToProduceClick}
            disabled={loading}
            title="带上当前在「制作章节」中勾选的章，进入「制作视频」页"
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-md hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Clapperboard size={15} className="shrink-0" />
            制作视频
          </button>
          <button
            type="button"
            onClick={() => handleCopyFullPage(copyBodyText)}
            title="复制元数据 + 阅读版纯正文（与原始 HTML/后台格式区分）"
            className="min-w-[4.5rem] rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 hover:border-slate-300 transition-colors"
          >
            复制
          </button>
        </div>
      </div>

      {aiChapterSplitMessage && (
        <div
          className={`mb-3 rounded-lg border px-3 py-2 text-[11px] font-medium ${
            aiChapterSplitMessage.includes('失败') ||
            aiChapterSplitMessage.includes('缺少') ||
            aiChapterSplitMessage.includes('配') ||
            aiChapterSplitMessage.includes('未找到') ||
            aiChapterSplitMessage.includes('无输出') ||
            aiChapterSplitMessage.includes('请设置') ||
            aiChapterSplitMessage.includes('.env') ||
            aiChapterSplitMessage.includes('未通过校验')
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : 'border-emerald-200 bg-emerald-50 text-emerald-900'
          }`}
        >
          {aiChapterSplitMessage}
        </div>
      )}

      {rewriteInfo && (
        <div className="mb-4 rounded-xl border border-violet-200 bg-violet-50/70 px-4 py-3 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold text-violet-900">
                当前正文：AI 改写版
                <span className="ml-2 rounded-full bg-white/80 px-2 py-0.5 text-[10px] text-violet-700">
                  模板 {rewriteInfo.templateName}
                </span>
              </p>
              <p className="mt-1 text-[10px] leading-relaxed text-violet-800/80">
                已保留原始小说 txt；当前阅读和章节识别会优先使用这份 AI 改写版正文，视频制作默认仍按原始正文流程。最近更新：{rewriteInfo.updatedAt}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRewriteEditorOpen((prev) => !prev)}
              className="rounded-md border border-violet-200 bg-white px-3 py-1.5 text-[10px] font-bold text-violet-700 hover:bg-violet-50"
            >
              {rewriteEditorOpen ? '收起编辑器' : '展开编辑器'}
            </button>
          </div>
          {rewriteEditorOpen && (
            <div className="mt-3 space-y-2">
              <textarea
                value={rewriteEditorValue}
                onChange={(event) => setRewriteEditorValue(event.target.value)}
                className="min-h-[260px] w-full rounded-lg border border-violet-200 bg-white px-3 py-3 text-xs leading-relaxed text-slate-700 outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-500/15"
                placeholder={rewriteEditorLoading ? '正在加载 AI 改写版正文...' : '在这里继续编辑 AI 改写版正文'}
                disabled={rewriteEditorLoading || rewriteEditorSaving}
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[10px] text-slate-500">
                  {rewriteEditorLoading
                    ? '正在读取完整改写版正文...'
                    : '这里只会保存 AI 改写版，不会覆盖原始小说 txt。'}
                </p>
                <button
                  type="button"
                  onClick={() => void handleSaveRewriteContent()}
                  disabled={rewriteEditorLoading || rewriteEditorSaving}
                  className="rounded-md bg-violet-600 px-3 py-1.5 text-[10px] font-bold text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {rewriteEditorSaving ? '保存中...' : '保存改写版'}
                </button>
              </div>
              {rewriteEditorMessage && (
                <p className={`text-[10px] ${rewriteEditorMessage.includes('失败') || rewriteEditorMessage.includes('不能为空') ? 'text-rose-600' : 'text-emerald-700'}`}>
                  {rewriteEditorMessage}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {!loading && !error && (
        <div
          className={`mb-4 rounded-xl border px-4 py-3 shadow-sm ${
            chapterSplitLooksSuspicious
              ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-sky-200 bg-sky-50 text-sky-900'
          }`}
        >
          <p className="text-[11px] font-bold">
            章节诊断：共 {chapterStats.sectionCount} 节，{chapterStats.chapterNos.length} 个可制作章号，正文约{' '}
            {chapterStats.plainTextLength.toLocaleString('zh-CN')} 字
            {chapterStats.generatedAt ? `，最近生成于 ${chapterStats.generatedAt}` : ''}
          </p>
          {chapterSummaryItems.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {chapterSummaryItems.map((item) => (
                <span
                  key={item.key}
                  className="inline-flex items-center rounded-full border border-white/70 bg-white/80 px-2.5 py-1 text-[10px] font-medium text-slate-700"
                  title={`${item.title} · ${item.charCount.toLocaleString('zh-CN')} 字`}
                >
                  {item.title} · {item.charCount.toLocaleString('zh-CN')} 字
                </span>
              ))}
            </div>
          )}
          {chapterSplitLooksSuspicious && (
            <p className="mt-2 text-[10px] leading-relaxed">
              当前正文已经偏长，但仍只识别到 1 节，基本可以判定这本书没有被合理切开。现在手动触发 AI 切章时，后端会拦截这种“只切出整本一节”的结果，不再静默生成不可信 sidecar。
            </p>
          )}
          {!chapterSplitLooksSuspicious && chapterDetail?.sections?.length ? (
            <p className="mt-2 text-[10px] leading-relaxed">
              当前阅读区优先展示服务端完整章节侧车，不受正文 5 万字预览截断影响。
            </p>
          ) : null}
        </div>
      )}

      <div className="mb-6 rounded-xl border-2 border-blue-100 bg-gradient-to-b from-blue-50/80 to-slate-50/90 px-4 py-3 shadow-sm">
        <p className="text-[11px] font-bold text-slate-700 mb-2">制作章节（勾选后点上方或本区「制作视频」）</p>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <p className="text-[10px] font-medium text-slate-600 min-w-0">
            {loading
              ? '正在识别当前小说可制作的章节...'
              : availableChapterNos.length > 0
                ? `当前共识别到 ${availableChapterNos.length} 个可制作章节，默认勾选前两章`
                : '当前还没有可勾选的章节（仍可进入制作页，按全书/默认规则入队）'}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            {!loading && availableChapterNos.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedChapterNos(availableChapterNos)}
                className="text-[10px] font-medium text-blue-600 hover:text-blue-700"
              >
                全选
              </button>
            )}
            <button
              type="button"
              onClick={handleGoToProduceClick}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-[10px] font-bold text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Clapperboard size={12} className="shrink-0" />
              制作视频
            </button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {!loading && availableChapterNos.length > 0 ? (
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
              {loading ? '章节识别中...' : '加载正文后，此处会列出与制作页一致的可选章节。'}
            </span>
          )}
        </div>
        {chapterOptionsMessage && (
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">{chapterOptionsMessage}</p>
        )}
        {selectedChapterNos.length > 0 && !loading && (
          <p className="mt-1.5 text-[10px] text-blue-600">
            当前制作：{normalizeChapterNos(selectedChapterNos)
              .map((no) => `第${String(no).padStart(2, '0')}章`)
              .join('、')}
          </p>
        )}
      </div>

      {bookInfo && (
        <div className="bg-white rounded-xl border border-slate-200 p-4 mb-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
            <div className="flex items-center gap-2 min-w-0">
              <User size={14} className="text-slate-400 flex-shrink-0" />
              <span className="text-sm text-slate-600 truncate" title={bookInfo.author || ''}>
                {bookInfo.author || '未知作者'}
              </span>
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <Library size={14} className="text-slate-400 flex-shrink-0" />
              <span className="text-sm text-slate-600">{formatNovelSource(bookInfo.source)}</span>
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <Tag size={14} className="text-slate-400 flex-shrink-0" />
              <span className="text-sm text-slate-600 truncate" title={bookInfo.categoryText || ''}>
                {bookInfo.categoryText || '未分类'}
              </span>
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <Calendar size={14} className="text-slate-400 flex-shrink-0" />
              <span className="text-sm text-slate-600">{displayShelfDate(bookInfo)}</span>
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <FileText size={14} className="text-slate-400 flex-shrink-0" />
              <span className="text-sm text-slate-600">{(bookInfo.wordCount || 0).toFixed(0)} 字</span>
            </div>
          </div>
        </div>
      )}

      {!loading && !error && !bookInfo && (
        <p className="text-xs text-amber-800/90 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 mb-4">
          未在小说库中匹配到本书记录，无法显示作者与来源等元数据（仅展示已加载的本地正文文件）。
        </p>
      )}

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-slate-400">
            <div className="animate-pulse flex flex-col items-center gap-3">
              <BookOpen size={32} />
              <span>加载中...</span>
            </div>
          </div>
        ) : error ? (
          <div className="p-12 text-center text-red-400">
            <p>{error}</p>
          </div>
        ) : content ? (
          <div className="max-h-[min(70vh,900px)] overflow-y-auto custom-scrollbar">
            <p className="text-[11px] text-slate-500 px-5 sm:px-6 pt-4 pb-0 leading-relaxed">
              阅读版：已去掉 HTML/平台标签与仅装饰用的分隔线；当前展示源为
              {contentSource === 'rewrite' ? ' AI 改写版正文' : ' 原始正文'}。多章时章节之间空开约三行，便于阅读。
            </p>
            {displaySections.length <= 1 && displaySections[0]?.title === '全文' ? (
              <div className="p-5 sm:p-6 pt-2">
                <p className="text-[11px] text-slate-400 mb-3">
                  未识别到「第N章」/「【第N章】」或（长文下）独立一行的纯数字分节标记，以下为阅读版整段。
                </p>
                <div className="flex items-start justify-between gap-2 mb-3">
                  <span className="text-sm font-bold text-slate-800 min-w-0">全文</span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleGoToProduceClick}
                      disabled={loading}
                      title="按上方「制作章节」勾选入队；未勾选时由制作页默认规则"
                      className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 shadow-sm hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      制作视频
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyOneChapter('chapter-full', {
                          title: '全文',
                          body: displaySections[0]?.body ?? displayPlain,
                        })
                      }
                      title="复制本段阅读版正文"
                      className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 shadow-sm hover:bg-slate-50"
                    >
                      复制
                    </button>
                  </div>
                </div>
                <pre className="whitespace-pre-wrap text-sm text-slate-600 leading-relaxed font-sans break-words">
                  {displaySections[0]?.body ?? displayPlain}
                </pre>
              </div>
            ) : (
              <div className="p-2 sm:p-3">
                {displaySections.map((ch, i) => (
                  <section
                    key={`${i}-${ch.title.slice(0, 32)}`}
                    className={
                      i < displaySections.length - 1
                        ? 'mb-[4.5rem] border-b-0 p-3 sm:p-4'
                        : 'p-3 sm:p-4'
                    }
                    id={`ch-${i + 1}`}
                  >
                    <div className="mb-3 flex items-start justify-between gap-2 border-b border-slate-100 pb-2 sticky top-0 z-10 -mt-1 bg-white/95 py-1">
                      <h2 className="min-w-0 flex-1 break-words text-base font-bold text-slate-800 pr-1">
                        {ch.title}
                      </h2>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleProduceVideoForSection(ch.title, i)}
                          disabled={loading}
                          title="仅本章节入队（按标题中的「第N章」识别）"
                          className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 shadow-sm hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          制作视频
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyOneChapter(`chapter-${i}`, ch)}
                          title="复制本章节标题与正文（阅读版）"
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 shadow-sm hover:bg-slate-50"
                        >
                          复制
                        </button>
                      </div>
                    </div>
                    <pre className="whitespace-pre-wrap text-sm text-slate-600 leading-relaxed font-sans break-words">
                      {ch.body}
                    </pre>
                  </section>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="p-12 text-center text-slate-400">
            <p>暂无正文内容</p>
          </div>
        )}
      </div>
    </div>
  );
}
