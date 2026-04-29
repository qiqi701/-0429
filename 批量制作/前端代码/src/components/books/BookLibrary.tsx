import React from 'react';
import { Search, BookOpen, RefreshCcw, Trash2, Eye, MonitorPlay, SlidersHorizontal } from 'lucide-react';
import { AIPromptTemplate, BatchVideoTemplate, BookSource, Book, Material, TomatoNovel } from '../../types';
import { api, normalizeVideoTaskEnqueueResult } from '../../services/api';
import { bookRecencyMs, sortByLatestTimeDesc } from '../../utils/listTimeSort';
import {
  FICTION_ALL_FILTER_VALUES,
  type FictionFilterValue,
  fictionFilterLabel,
  resolveFictionDisplayCategory,
} from '../../utils/fictionCategory';
import { WordCountFilterControl } from '../shared/WordCountFilterControl';
import { matchesWordCount, parseWordCountInput, type WordCountFilterId } from '../../utils/wordCountFilters';
import { buildVideoLayoutFromTemplateConfig } from '../../utils/batchVideoTemplates';
import { ListPaginationFooter, LIST_PAGE_SIZE } from '../shared/ListPaginationFooter';

interface BookLibraryProps {
  additionalBooks?: Book[];
  onGoToProduce?: (data: {
    bookName: string;
    bookId: string;
    platform: string;
    styleCategory?: string;
    rawCategoryText?: string;
  }) => void;
  onGoToVideoLibrary?: () => void;
  onViewNovelDetail?: (bookId: string, title: string) => void;
}

interface BatchProduceState {
  status: 'idle' | 'submitting' | 'running' | 'done' | 'failed';
  total: number;
  submitted: number;
  trackedTasks: Array<{
    id: string;
    bookTitle: string;
    createdAt: string;
  }>;
  progress: number;
  chapterStrategy: 'first2' | 'all';
  estimatedVideoTotal?: number;
  message?: string;
}

interface AiRewriteProgressState {
  status: 'idle' | 'submitting' | 'running' | 'done' | 'failed';
  total: number;
  completed: number;
  taskIds: string[];
  progress: number;
  templateName?: string;
  message?: string;
}

type SpecificMode = 'random' | 'specific';
type OptionalSpecificMode = 'random' | 'specific' | 'none';
type DateFilter = 'All' | 'Today';
type BatchChapterStrategy = 'first2' | 'all';

function formatLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function dateOnly(value?: string) {
  const match = String(value || '').match(/(\d{4}-\d{2}-\d{2})/);
  return match?.[1] || '';
}

function displayImportedAt(book: Book) {
  return book.importedAt || book.addedAt || '-';
}

function displayShelfDate(book: Book) {
  return dateOnly(book.onShelfTime) || dateOnly(book.addedAt) || '-';
}

function batchChapterStrategyLabel(strategy: BatchChapterStrategy) {
  return strategy === 'all' ? '全部可识别任务' : '前两章';
}

function batchChapterStrategyHint(strategy: BatchChapterStrategy, totalBooks: number) {
  if (strategy === 'all') {
    return `按每书全部可识别任务生成视频`;
  }
  const estimated = totalBooks > 0 ? `，预计最多 ${totalBooks * 2} 条成片` : '';
  return `按每书前两章生成视频${estimated}`;
}

function mapNovelToBook(novel: TomatoNovel): Book {
  const sourceId = novel.sourceBookId || novel.id;
  const importedAt = novel.firstSeen || novel.latestUpdateTime || novel.onShelfTime;
  return {
    id: novel.id,
    sourceId,
    seq: novel.seq,
    source: novel.source || 'Fanqie',
    title: novel.name,
    author: novel.author,
    coverUrl: `https://picsum.photos/seed/${novel.id}/200/300`,
    description: novel.categoryText || '本地小说库',
    tags: novel.categoryText ? novel.categoryText.split('/').filter(Boolean) : [],
    wordCount: novel.wordCount ? Number((novel.wordCount / 10000).toFixed(2)) : undefined,
    chapterCount: novel.chapterCount,
    status: novel.creationStatus === 2 ? '完结' : '连载',
    primaryCategory: novel.categoryText || '未分类',
    currentStatus: novel.currentStatus || '已入库',
    addedAt: importedAt,
    importedAt,
    onShelfTime: novel.onShelfTime,
    lastUpdated: novel.latestUpdateTime || importedAt || novel.onShelfTime,
    aiChapterPreprocessed: novel.aiChapterPreprocessed,
    aiChapterAppliedAt: novel.aiChapterAppliedAt,
    aiRewriteAppliedAt: novel.aiRewriteAppliedAt,
    aiRewriteTemplateName: novel.aiRewriteTemplateName,
  };
}

export default function BookLibrary({
  additionalBooks = [],
  onGoToProduce,
  onGoToVideoLibrary,
  onViewNovelDetail,
}: BookLibraryProps) {
  const [searchTerm, setSearchTerm] = React.useState('');
  const [activeSource, setActiveSource] = React.useState<BookSource | 'All'>('All');
  const [dateFilter, setDateFilter] = React.useState<DateFilter>('All');
  const [wordCountFilter, setWordCountFilter] = React.useState<WordCountFilterId>('All');
  const [draftWordCountFilter, setDraftWordCountFilter] = React.useState<WordCountFilterId>('All');
  const [customWordMin, setCustomWordMin] = React.useState('');
  const [customWordMax, setCustomWordMax] = React.useState('');
  const [draftWordMin, setDraftWordMin] = React.useState('');
  const [draftWordMax, setDraftWordMax] = React.useState('');
  const [draftWordMaxUnlimited, setDraftWordMaxUnlimited] = React.useState(true);
  const [wordCountFilterError, setWordCountFilterError] = React.useState<string | null>(null);
  const [fictionFilter, setFictionFilter] = React.useState<FictionFilterValue>('All');
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());
  const [books, setBooks] = React.useState<Book[]>([]);
  const [materials, setMaterials] = React.useState<Material[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isMaterialsLoading, setIsMaterialsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [libraryActionMessage, setLibraryActionMessage] = React.useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [deletingBookId, setDeletingBookId] = React.useState<string | null>(null);
  const [materialsError, setMaterialsError] = React.useState<string | null>(null);
  const [backgroundMode, setBackgroundMode] = React.useState<SpecificMode>('random');
  const [topLayerMode, setTopLayerMode] = React.useState<OptionalSpecificMode>('random');
  const [endFrameMode, setEndFrameMode] = React.useState<OptionalSpecificMode>('random');
  const [bgmMode, setBgmMode] = React.useState<SpecificMode>('random');
  const [selectedBackgroundId, setSelectedBackgroundId] = React.useState<string | null | undefined>(undefined);
  const [selectedTopLayerId, setSelectedTopLayerId] = React.useState<string | null | undefined>(undefined);
  const [selectedEndFrameId, setSelectedEndFrameId] = React.useState<string | null | undefined>(undefined);
  const [selectedBgmId, setSelectedBgmId] = React.useState<string | null | undefined>(undefined);
  const [batchProduceState, setBatchProduceState] = React.useState<BatchProduceState>({
    status: 'idle',
    total: 0,
    submitted: 0,
    trackedTasks: [],
    progress: 0,
    chapterStrategy: 'first2',
  });
  const [batchTemplates, setBatchTemplates] = React.useState<BatchVideoTemplate[]>([]);
  const [batchTemplatesError, setBatchTemplatesError] = React.useState<string | null>(null);
  const [selectedBatchTemplateId, setSelectedBatchTemplateId] = React.useState('');
  const [batchChapterStrategy, setBatchChapterStrategy] = React.useState<BatchChapterStrategy>('first2');
  const [aiTemplates, setAiTemplates] = React.useState<AIPromptTemplate[]>([]);
  const [aiTemplatesError, setAiTemplatesError] = React.useState<string | null>(null);
  const [selectedAiTemplateId, setSelectedAiTemplateId] = React.useState('');
  const [aiRewriteState, setAiRewriteState] = React.useState<AiRewriteProgressState>({
    status: 'idle',
    total: 0,
    completed: 0,
    taskIds: [],
    progress: 0,
  });
  const [libraryPage, setLibraryPage] = React.useState(1);

  const loadBooks = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const novels = await api.getNovelLibraryBooks();
      setBooks(novels.map(mapNovelToBook));
      setError(null);
    } catch (err) {
      setBooks([]);
      setError(err instanceof Error ? err.message : '无法连接本地 API');
    } finally {
      setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadBooks();
  }, [loadBooks]);

  React.useEffect(() => {
    let isCancelled = false;
    const loadMaterials = async () => {
      setIsMaterialsLoading(true);
      try {
        const data = await api.getMaterials();
        if (isCancelled) return;
        setMaterials(data);
        setMaterialsError(null);
      } catch (err) {
        if (isCancelled) return;
        setMaterials([]);
        setMaterialsError(err instanceof Error ? err.message : '素材库读取失败');
      } finally {
        if (!isCancelled) setIsMaterialsLoading(false);
      }
    };

    loadMaterials();
    return () => {
      isCancelled = true;
    };
  }, []);

  React.useEffect(() => {
    if (selectedAiTemplateId && !aiTemplates.some((item) => item.id === selectedAiTemplateId)) {
      setSelectedAiTemplateId('');
    }
  }, [aiTemplates, selectedAiTemplateId]);

  React.useEffect(() => {
    let isCancelled = false;
    const loadAiTemplates = async () => {
      try {
        const data = await api.getAiTemplates();
        if (isCancelled) return;
        const rewriteTemplates = data.filter((item) => item.type === 'Rewrite' && item.isActive !== false);
        setAiTemplates(rewriteTemplates);
        setAiTemplatesError(null);
      } catch (err) {
        if (isCancelled) return;
        setAiTemplates([]);
        setAiTemplatesError(err instanceof Error ? err.message : 'AI 改写模板读取失败');
      }
    };
    loadAiTemplates();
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

  const allBooks = React.useMemo(() => {
    const merged = new Map<string, Book>();
    [...books, ...additionalBooks].forEach((book) => {
      merged.set(`${book.source}:${book.sourceId}`, book);
    });
    return Array.from(merged.values());
  }, [additionalBooks, books]);

  const bookDisplayCategory = React.useCallback((book: Book) => {
    return resolveFictionDisplayCategory(book.primaryCategory || book.description, book.title);
  }, []);

  const applyWordCountFilter = React.useCallback(() => {
    const nextMin = draftWordMin.trim();
    const nextMax = draftWordMaxUnlimited ? '' : draftWordMax.trim();
    const minValue = parseWordCountInput(nextMin);
    const maxValue = parseWordCountInput(nextMax);
    if (minValue != null && maxValue != null && minValue > maxValue) {
      setWordCountFilterError('最小字数不能大于最大字数');
      return;
    }
    setWordCountFilterError(null);
    setWordCountFilter(draftWordCountFilter);
    setCustomWordMin(nextMin);
    setCustomWordMax(nextMax);
  }, [draftWordCountFilter, draftWordMax, draftWordMaxUnlimited, draftWordMin]);

  const appliedWordRangeText = React.useMemo(() => {
    const minValue = parseWordCountInput(customWordMin);
    const maxValue = parseWordCountInput(customWordMax);
    if (minValue == null && maxValue == null) return '全部字数';
    if (minValue != null && maxValue == null) return `${minValue} 字以上`;
    if (minValue == null && maxValue != null) return `${maxValue} 字以下`;
    return `${minValue} - ${maxValue} 字`;
  }, [customWordMax, customWordMin]);

  const filteredBooks = React.useMemo(() => {
    const list = allBooks.filter((book) => {
      const matchesSearch =
        book.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
        book.author.toLowerCase().includes(searchTerm.toLowerCase()) ||
        book.sourceId.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesSource = activeSource === 'All' || book.source === activeSource;
      const today = formatLocalDate();
      const matchesToday =
        dateFilter === 'All' ||
        displayShelfDate(book) === today ||
        String(book.importedAt || '').startsWith(today);
      const matchesWordRange = matchesWordCount(
        book.wordCount !== undefined ? Math.round(book.wordCount * 10000) : undefined,
        wordCountFilter,
        customWordMin,
        customWordMax,
      );
      const displayCat = bookDisplayCategory(book);
      const matchesFiction = fictionFilter === 'All' || displayCat === fictionFilter;
      return matchesSearch && matchesSource && matchesToday && matchesWordRange && matchesFiction;
    });
    return sortByLatestTimeDesc(list, bookRecencyMs);
  }, [allBooks, searchTerm, activeSource, dateFilter, wordCountFilter, customWordMin, customWordMax, fictionFilter, bookDisplayCategory]);

  React.useEffect(() => {
    setLibraryPage(1);
  }, [searchTerm, activeSource, dateFilter, wordCountFilter, fictionFilter, customWordMin, customWordMax]);

  const bookListTotalPages = Math.max(1, Math.ceil(filteredBooks.length / LIST_PAGE_SIZE));
  const librarySafePage = Math.min(libraryPage, bookListTotalPages);
  const pagedBooks = filteredBooks.slice(
    (librarySafePage - 1) * LIST_PAGE_SIZE,
    librarySafePage * LIST_PAGE_SIZE,
  );

  React.useEffect(() => {
    if (libraryPage !== librarySafePage) setLibraryPage(librarySafePage);
  }, [libraryPage, librarySafePage]);

  const isAllSelected = React.useMemo(
    () => pagedBooks.length > 0 && pagedBooks.every((book) => selectedIds.has(book.id)),
    [pagedBooks, selectedIds],
  );

  const getPlatformName = (source: BookSource) => {
    if (source === 'QiMao') return '七猫';
    if (source === 'Fanqie') return '番茄';
    return '其他';
  };

  const selectedBooks = React.useMemo(
    () => allBooks.filter((book) => selectedIds.has(book.id)),
    [allBooks, selectedIds],
  );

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
    () => materials.filter((material) => material.type === 'BGM'),
    [materials],
  );
  const bgmMaterialsByCategory = React.useMemo(() => {
    const map = new Map<string, Material[]>();
    for (const m of bgmMaterials) {
      const cat = (m.category || '').trim() || '其他';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(m);
    }
    const entries = Array.from(map.entries());
    entries.sort(([a], [b]) => a.localeCompare(b, 'zh-Hans-CN'));
    for (const [, list] of entries) {
      list.sort((x, y) => x.name.localeCompare(y.name, 'zh-Hans-CN'));
    }
    return entries;
  }, [bgmMaterials]);

  const selectedTopLayerMaterial = React.useMemo((): Material | null => {
    if (selectedTopLayerId == null || selectedTopLayerId === undefined) return null;
    return topLayerMaterials.find((m) => m.id === selectedTopLayerId) ?? null;
  }, [topLayerMaterials, selectedTopLayerId]);

  const selectedEndFrameMaterial = React.useMemo((): Material | null => {
    if (selectedEndFrameId == null || selectedEndFrameId === undefined) return null;
    return endFrameMaterials.find((m) => m.id === selectedEndFrameId) ?? null;
  }, [endFrameMaterials, selectedEndFrameId]);

  React.useEffect(() => {
    if (selectedBackgroundId === undefined && backgroundMaterials.length > 0) {
      setSelectedBackgroundId(backgroundMaterials[0].id);
    }
  }, [backgroundMaterials, selectedBackgroundId]);

  React.useEffect(() => {
    if (selectedTopLayerId === undefined && topLayerMaterials.length > 0) {
      setSelectedTopLayerId(topLayerMaterials[0].id);
    }
  }, [selectedTopLayerId, topLayerMaterials]);

  React.useEffect(() => {
    if (selectedEndFrameId === undefined && endFrameMaterials.length > 0) {
      setSelectedEndFrameId(endFrameMaterials[0].id);
    }
  }, [selectedEndFrameId, endFrameMaterials]);

  React.useEffect(() => {
    if (selectedBgmId === undefined && bgmMaterials.length > 0) {
      setSelectedBgmId(bgmMaterials[0].id);
    }
  }, [bgmMaterials, selectedBgmId]);

  const batchMaterialPayload = React.useMemo(() => ({
    backgroundId: backgroundMode === 'specific' ? (selectedBackgroundId ?? null) : undefined,
    topLayerId:
      topLayerMode === 'none'
        ? null
        : topLayerMode === 'specific'
          ? (selectedTopLayerId ?? null)
          : undefined,
    endFrameId:
      endFrameMode === 'none'
        ? null
        : endFrameMode === 'specific'
          ? (selectedEndFrameId ?? null)
          : undefined,
    bgmId: bgmMode === 'specific' ? (selectedBgmId ?? null) : undefined,
  }), [
    backgroundMode,
    bgmMode,
    endFrameMode,
    selectedBackgroundId,
    selectedBgmId,
    selectedEndFrameId,
    selectedTopLayerId,
    topLayerMode,
  ]);

  const selectedBatchTemplate = React.useMemo(
    () => batchTemplates.find((item) => item.id === selectedBatchTemplateId) ?? null,
    [batchTemplates, selectedBatchTemplateId],
  );
  const selectedAiTemplate = React.useMemo(
    () => aiTemplates.find((item) => item.id === selectedAiTemplateId) ?? null,
    [aiTemplates, selectedAiTemplateId],
  );

  const batchMaxRenderTasks = batchChapterStrategy === 'first2' ? 2 : undefined;
  const estimatedBatchVideoTotal = batchChapterStrategy === 'first2'
    ? selectedBooks.length * 2
    : undefined;

  const batchProgress =
    batchProduceState.status === 'submitting'
      ? batchProduceState.total > 0
        ? Math.round((batchProduceState.submitted / batchProduceState.total) * 100)
        : 0
      : batchProduceState.progress;

  React.useEffect(() => {
    if (batchProduceState.status !== 'running' || batchProduceState.trackedTasks.length === 0) return;

    let isCancelled = false;
    const refreshProgress = async () => {
      try {
        const tasks = await api.getRuntimeTasks({
          ids: batchProduceState.trackedTasks.map((task) => task.id),
        });
        if (isCancelled) return;

        const trackedTasks = batchProduceState.trackedTasks.map((trackedTask) =>
          tasks.find((task) => task.id === trackedTask.id) || null,
        );
        const knownTasks = trackedTasks.filter((task): task is NonNullable<typeof task> => task !== null);
        if (knownTasks.length === 0) return;

        const totalTracked = batchProduceState.trackedTasks.length;
        const averageProgress = Math.round(
          trackedTasks.reduce((sum, task) => sum + (task?.progress ?? 0), 0) / totalTracked,
        );
        const completedCount = trackedTasks.filter((task) => task?.status === 'Completed').length;
        const failedCount = trackedTasks.filter((task) => task?.status === 'Failed').length;
        const finishedCount = completedCount + failedCount;

        if (finishedCount === totalTracked) {
          setBatchProduceState((prev) => ({
            ...prev,
            status: failedCount > 0 ? 'failed' : 'done',
            submitted: totalTracked,
            progress: 100,
            message:
              failedCount > 0
                ? `批量制作完成：成功 ${completedCount} 本，失败 ${failedCount} 本（${batchChapterStrategyHint(prev.chapterStrategy, prev.total)}）`
                : `批量制作完成：${completedCount} 本小说已进入成片产出（${batchChapterStrategyHint(prev.chapterStrategy, prev.total)}）`,
          }));
          return;
        }

        setBatchProduceState((prev) => ({
          ...prev,
          submitted: finishedCount,
          progress: averageProgress,
          message: `后台制作中：已完成 ${completedCount}/${totalTracked} 本，失败 ${failedCount} 本（${batchChapterStrategyHint(prev.chapterStrategy, prev.total)}）`,
        }));
      } catch (err) {
        if (isCancelled) return;
        setBatchProduceState((prev) => ({
          ...prev,
          status: 'failed',
          message: `制作进度同步失败：${err instanceof Error ? err.message : '无法连接本地 API'}`,
        }));
      }
    };

    refreshProgress();
    const timer = window.setInterval(refreshProgress, 3000);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [batchProduceState.status, batchProduceState.trackedTasks]);

  React.useEffect(() => {
    if (aiRewriteState.status !== 'running' || aiRewriteState.taskIds.length === 0) return;

    let isCancelled = false;
    const refreshProgress = async () => {
      try {
        const tasks = await api.getRuntimeTasks({ ids: aiRewriteState.taskIds });
        if (isCancelled) return;
        const totalTracked = aiRewriteState.taskIds.length;
        const completedCount = tasks.filter((task) => task.status === 'Completed').length;
        const failedCount = tasks.filter((task) => task.status === 'Failed').length;
        const finishedCount = completedCount + failedCount;
        const averageProgress = totalTracked > 0
          ? Math.round(tasks.reduce((sum, task) => sum + (task.progress || 0), 0) / totalTracked)
          : 0;

        if (finishedCount >= totalTracked) {
          await loadBooks();
          setAiRewriteState((prev) => ({
            ...prev,
            status: failedCount > 0 ? 'failed' : 'done',
            completed: finishedCount,
            progress: 100,
            message:
              failedCount > 0
                ? `AI 改写完成：成功 ${completedCount} 本，失败 ${failedCount} 本。`
                : `AI 改写完成：${completedCount} 本小说已生成改写版正文。`,
          }));
          return;
        }

        setAiRewriteState((prev) => ({
          ...prev,
          completed: finishedCount,
          progress: Math.max(prev.progress, averageProgress),
          message: `AI 改写执行中：已完成 ${completedCount}/${totalTracked} 本，失败 ${failedCount} 本。`,
        }));
      } catch (err) {
        if (isCancelled) return;
        setAiRewriteState((prev) => ({
          ...prev,
          status: 'failed',
          message: `AI 改写进度同步失败：${err instanceof Error ? err.message : '无法连接本地 API'}`,
        }));
      }
    };

    void refreshProgress();
    const timer = window.setInterval(() => {
      void refreshProgress();
    }, 2500);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [aiRewriteState.status, aiRewriteState.taskIds, loadBooks]);

  const toggleSelectAll = () => {
    const idsOnPage = pagedBooks.map((b) => b.id);
    const allPageSelected = idsOnPage.length > 0 && idsOnPage.every((id) => selectedIds.has(id));
    const next = new Set(selectedIds);
    if (allPageSelected) {
      idsOnPage.forEach((id) => next.delete(id));
    } else {
      idsOnPage.forEach((id) => next.add(id));
    }
    setSelectedIds(next);
  };

  const toggleSelectOne = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedIds(next);
  };

  const handleDeleteBook = React.useCallback(
    async (book: Book) => {
      const targetId = String(book.sourceId || book.id || '').trim();
      if (!targetId || deletingBookId) return;
      const confirmed = window.confirm(
        `确定要从小说库删除《${book.title}》吗？\n\n这会删除本地小说 txt，并同步清理该书的章节 sidecar / AI 改写缓存。`,
      );
      if (!confirmed) return;

      setDeletingBookId(book.id);
      setLibraryActionMessage(null);
      try {
        await api.deleteNovelFromLibrary(targetId, book.title);
        setBooks((prev) => prev.filter((item) => item.id !== book.id));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          next.delete(book.id);
          return next;
        });
        setLibraryActionMessage({ type: 'success', text: `已删除《${book.title}》。` });
        await loadBooks();
      } catch (err) {
        setLibraryActionMessage({
          type: 'error',
          text: `删除失败：${err instanceof Error ? err.message : '无法连接本地 API'}`,
        });
      } finally {
        setDeletingBookId(null);
      }
    },
    [deletingBookId, loadBooks],
  );

  const handleBatchProduce = async () => {
    if (selectedBooks.length === 0 || batchProduceState.status === 'submitting') return;

    setBatchProduceState({
      status: 'submitting',
      total: selectedBooks.length,
      submitted: 0,
      trackedTasks: [],
      progress: 0,
      chapterStrategy: batchChapterStrategy,
      estimatedVideoTotal: estimatedBatchVideoTotal,
      message: `准备提交 ${selectedBooks.length} 本小说（${batchChapterStrategyHint(batchChapterStrategy, selectedBooks.length)}）`,
    });

    try {
      const payload = selectedBooks.map((book, index) => {
        setBatchProduceState({
          status: 'submitting',
          total: selectedBooks.length,
          submitted: index + 1,
          trackedTasks: [],
          progress: Math.round(((index + 1) / selectedBooks.length) * 100),
          chapterStrategy: batchChapterStrategy,
          estimatedVideoTotal: estimatedBatchVideoTotal,
          message: `正在提交：${book.title}（${batchChapterStrategyLabel(batchChapterStrategy)}）`,
        });
        return {
          bookName: book.title,
          bookId: book.sourceId,
          platform: getPlatformName(book.source),
        };
      });

      const raw = await api.createVideoTasksBatch({
        books: payload,
        contentSource: 'original',
        maxRenderTasks: batchMaxRenderTasks,
        ...batchMaterialPayload,
        layout: selectedBatchTemplate ? buildVideoLayoutFromTemplateConfig(selectedBatchTemplate.config) : undefined,
      });
      const { tasks, total } = normalizeVideoTaskEnqueueResult(raw);
      setBatchProduceState({
        status: 'running',
        total,
        submitted: 0,
        trackedTasks: tasks.map((task) => ({
          id: task.id,
          bookTitle: task.bookTitle,
          createdAt: task.createdAt,
        })),
        progress: 0,
        chapterStrategy: batchChapterStrategy,
        estimatedVideoTotal: batchChapterStrategy === 'first2' ? total * 2 : undefined,
        message: `已提交 ${total} 本小说到异步制作队列（${batchChapterStrategyHint(batchChapterStrategy, total)}）`,
      });
      setSelectedIds(new Set());
      onGoToVideoLibrary?.();
    } catch (err) {
      setBatchProduceState({
        status: 'failed',
        total: selectedBooks.length,
        submitted: 0,
        trackedTasks: [],
        progress: 0,
        chapterStrategy: batchChapterStrategy,
        estimatedVideoTotal: estimatedBatchVideoTotal,
        message: `批量制作提交失败：${err instanceof Error ? err.message : '无法连接本地 API'}`,
      });
    }
  };

  const handleBatchAiRewrite = async () => {
    if (selectedBooks.length === 0 || !selectedAiTemplate) return;
    setAiRewriteState({
      status: 'submitting',
      total: selectedBooks.length,
      completed: 0,
      taskIds: [],
      progress: 5,
      templateName: selectedAiTemplate.name,
      message: `正在提交 ${selectedBooks.length} 本小说的 AI 改写任务...`,
    });

    try {
      const result = await api.enqueueNovelAiRewrite({
        templateId: selectedAiTemplate.id,
        books: selectedBooks.map((book) => ({
          id: book.id,
          bookId: book.sourceId,
          title: book.title,
          platform: getPlatformName(book.source),
        })),
      });
      setAiRewriteState({
        status: 'running',
        total: result.total,
        completed: 0,
        taskIds: result.tasks.map((task) => task.id),
        progress: 10,
        templateName: selectedAiTemplate.name,
        message:
          result.missingBooks && result.missingBooks.length > 0
            ? `已提交 ${result.total} 本改写任务；以下小说未命中本地正文，已跳过：${result.missingBooks.join('、')}`
            : result.deduped && result.deduped > 0
              ? `已提交 ${result.total} 本改写任务，其中 ${result.deduped} 本沿用了正在执行中的同模板任务。`
              : `已提交 ${result.total} 本小说的 AI 改写任务。`,
      });
    } catch (err) {
      setAiRewriteState({
        status: 'failed',
        total: selectedBooks.length,
        completed: 0,
        taskIds: [],
        progress: 0,
        templateName: selectedAiTemplate.name,
        message: `AI 改写提交失败：${err instanceof Error ? err.message : '无法连接本地 API'}`,
      });
    }
  };

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="grid grid-cols-1 gap-3">
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-[minmax(18rem,1.45fr)_minmax(8.5rem,0.65fr)_minmax(8.5rem,0.65fr)_minmax(9.5rem,0.75fr)_minmax(8.5rem,0.65fr)]">
            <div className="relative min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
              <input
                type="text"
                placeholder="搜索书名、作者或 ID..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-4 py-2 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-blue-500/20 bg-white transition-all"
              />
            </div>
            <select
              value={activeSource}
              onChange={(e) => setActiveSource(e.target.value as BookSource | 'All')}
              className="min-w-0 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white"
            >
              <option value="All">全部书籍</option>
              <option value="Fanqie">番茄小说</option>
              <option value="QiMao">七猫中文</option>
              <option value="Local">手动导入</option>
            </select>
            <select
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as DateFilter)}
              className="min-w-0 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white"
            >
              <option value="All">全部日期</option>
              <option value="Today">今日上架/导入</option>
            </select>
            <WordCountFilterControl
              value={draftWordCountFilter}
              onChange={(value) => {
                setDraftWordCountFilter(value);
                setWordCountFilter(value);
                setCustomWordMin('');
                setCustomWordMax('');
                setDraftWordMin('');
                setDraftWordMax('');
                setDraftWordMaxUnlimited(true);
                setWordCountFilterError(null);
              }}
              customMin={draftWordMin}
              customMax={draftWordMax}
              onCustomMinChange={setDraftWordMin}
              onCustomMaxChange={(value) => {
                setDraftWordMax(value);
                if (value.trim()) setDraftWordMaxUnlimited(false);
              }}
              maxUnlimited={draftWordMaxUnlimited}
              onMaxUnlimitedChange={(value) => {
                setDraftWordMaxUnlimited(value);
                if (value) {
                  setDraftWordMax('');
                }
              }}
              showCustomRange={false}
            />
            <select
              value={fictionFilter}
              onChange={(e) => setFictionFilter(e.target.value as FictionFilterValue)}
              className="min-w-0 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white"
            >
              {FICTION_ALL_FILTER_VALUES.map((v) => (
                <option key={v} value={v}>
                  {fictionFilterLabel(v)}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5">
            <div className="grid grid-cols-1 gap-2 lg:grid-cols-[minmax(8.5rem,0.7fr)_minmax(15rem,1fr)_minmax(15rem,1fr)] 2xl:grid-cols-[minmax(8.5rem,0.7fr)_minmax(15rem,1fr)_minmax(15rem,1fr)_minmax(10rem,0.75fr)_minmax(10rem,0.75fr)_minmax(8.5rem,0.65fr)]">
              <select
                value={batchChapterStrategy}
                onChange={(e) => setBatchChapterStrategy(e.target.value as BatchChapterStrategy)}
                className="min-w-0 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white"
                title="批量制作默认按每本书的前两章，或全部可识别任务生成视频"
              >
                <option value="first2">批量章节：前两章</option>
                <option value="all">批量章节：全部</option>
              </select>
              <select
                value={selectedBatchTemplateId}
                onChange={(e) => setSelectedBatchTemplateId(e.target.value)}
                className="min-w-0 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white"
                title="选择在制作视频页保存的批量模板，将其版式用于本次批量视频生产"
              >
                <option value="">批量模板：使用当前默认版式</option>
                {batchTemplates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                  </option>
                ))}
              </select>
              <select
                value={selectedAiTemplateId}
                onChange={(e) => setSelectedAiTemplateId(e.target.value)}
                className="min-w-0 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white"
                title="选择一个 AI 改写模板，对当前勾选的小说正文批量生成改写版"
              >
                <option value="">AI 改写模板：不使用（默认）</option>
                {aiTemplates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                  </option>
                ))}
              </select>
              <button
                onClick={() => void handleBatchAiRewrite()}
                disabled={selectedBooks.length === 0 || !selectedAiTemplate || aiRewriteState.status === 'submitting' || aiRewriteState.status === 'running'}
                className={`relative min-w-0 overflow-hidden px-3 py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-2 transition-all whitespace-nowrap ${
                  selectedBooks.length > 0 && selectedAiTemplate && aiRewriteState.status !== 'submitting' && aiRewriteState.status !== 'running'
                    ? 'bg-violet-600 text-white hover:bg-violet-700'
                    : 'bg-slate-100 text-slate-400'
                }`}
              >
                {(aiRewriteState.status === 'submitting' || aiRewriteState.status === 'running') && (
                  <span className="absolute inset-y-0 left-0 bg-violet-400/20 transition-all" style={{ width: `${aiRewriteState.progress}%` }} />
                )}
                <span className="relative truncate">
                  {aiRewriteState.status === 'submitting' || aiRewriteState.status === 'running'
                    ? `AI 改写 ${aiRewriteState.progress}%`
                    : selectedBooks.length > 0
                      ? `批量 AI 改写 (${selectedBooks.length})`
                      : '批量 AI 改写'}
                </span>
              </button>
              <button
                onClick={handleBatchProduce}
                disabled={selectedBooks.length === 0 || batchProduceState.status === 'submitting' || batchProduceState.status === 'running'}
                className={`relative min-w-0 overflow-hidden px-3 py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-2 transition-all whitespace-nowrap ${
                  selectedBooks.length > 0 && batchProduceState.status !== 'submitting' && batchProduceState.status !== 'running'
                    ? 'bg-orange-600 text-white hover:bg-orange-700'
                    : 'bg-slate-100 text-slate-400'
                }`}
              >
                {(batchProduceState.status === 'submitting' || batchProduceState.status === 'running') && (
                  <span className="absolute inset-y-0 left-0 bg-orange-500/20 transition-all" style={{ width: `${batchProgress}%` }} />
                )}
                <MonitorPlay size={14} className={`shrink-0 ${batchProduceState.status === 'submitting' || batchProduceState.status === 'running' ? 'animate-pulse' : ''}`} />
                <span className="relative truncate">
                  {batchProduceState.status === 'submitting' || batchProduceState.status === 'running'
                    ? `制作视频 ${batchProgress}%`
                    : selectedBooks.length > 0
                      ? `批量制作视频 (${selectedBooks.length})`
                      : '批量制作视频'}
                </span>
              </button>
              <button
                onClick={loadBooks}
                className="min-w-0 px-3 py-2 bg-white text-slate-600 border border-slate-200 rounded-lg text-xs font-bold flex items-center justify-center gap-2 hover:bg-slate-50 whitespace-nowrap"
              >
                <RefreshCcw size={14} />
                同步状态
              </button>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-bold text-slate-400">
          <BookOpen size={13} />
          当前共 {filteredBooks.length} 本，当前字数范围：{appliedWordRangeText}。
          {wordCountFilterError && <span className="text-rose-500">{wordCountFilterError}</span>}
          <span className="text-slate-500">批量章节策略：{batchChapterStrategyLabel(batchChapterStrategy)}</span>
          {selectedBatchTemplate && (
            <span className="text-violet-600">当前批量模板：{selectedBatchTemplate.name}</span>
          )}
          {!selectedBatchTemplate && batchTemplatesError && (
            <span className="text-rose-500">批量模板读取失败：{batchTemplatesError}</span>
          )}
          {aiTemplatesError && (
            <span className="text-rose-500">AI 改写模板读取失败：{aiTemplatesError}</span>
          )}
          {!selectedAiTemplate && !aiTemplatesError && (
            <span className="text-slate-500">当前 AI 模板：未使用（默认）</span>
          )}
          {selectedAiTemplate && (
            <span className="text-violet-600">当前 AI 模板：{selectedAiTemplate.name}</span>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-700">
          本地小说列表读取失败：{error}
        </div>
      )}

      {libraryActionMessage && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs font-bold ${
            libraryActionMessage.type === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-600'
              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
          }`}
        >
          {libraryActionMessage.text}
        </div>
      )}

      {!error && !isLoading && allBooks.length === 0 && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-6 text-sm font-medium text-slate-500">
          本地接口已连接，但当前还没有可制作的小说。
        </div>
      )}

      <div className="bg-white rounded-lg border border-slate-200 shadow-sm p-4">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-orange-50 text-orange-600 flex items-center justify-center">
                <SlidersHorizontal size={16} />
              </div>
              <div>
                <p className="text-sm font-black text-slate-800">批量制作素材策略</p>
                <p className="text-[10px] text-slate-400 font-bold">
                  和单个制作一致：随机表示按小说分配，指定表示整批共用所选素材。
                </p>
              </div>
            </div>
            <span className="text-[10px] font-bold text-slate-400">
              {isMaterialsLoading
                ? '素材扫描中...'
                : `背景 ${backgroundMaterials.length} / 顶层 ${topLayerMaterials.length} / 尾帧 ${endFrameMaterials.length} / BGM ${bgmMaterials.length}（${bgmMaterialsByCategory.length} 类）`}
            </span>
          </div>

          {materialsError && (
            <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] font-bold text-amber-700">
              批量制作素材读取失败：{materialsError}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            <div className="rounded-lg border border-slate-100 bg-slate-50/60 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black text-slate-600">背景图</span>
                <span className="text-[10px] text-slate-400 font-bold">默认随机</span>
              </div>
              <div className="flex gap-3">
                {[
                  { label: '随机', value: 'random' as const },
                  { label: '指定', value: 'specific' as const },
                ].map((item) => (
                  <label key={item.value} className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
                    <input
                      type="radio"
                      checked={backgroundMode === item.value}
                      onChange={() => setBackgroundMode(item.value)}
                      className="accent-orange-600"
                    />
                    {item.label}
                  </label>
                ))}
              </div>
              <select
                value={selectedBackgroundId ?? '__none__'}
                onChange={(e) => setSelectedBackgroundId(e.target.value === '__none__' ? null : e.target.value)}
                disabled={backgroundMode !== 'specific'}
                className="w-full px-2 py-1.5 rounded border border-slate-200 bg-white text-xs outline-none disabled:opacity-60"
              >
                <option value="__none__">不指定，回退随机</option>
                {backgroundMaterials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.category ? `${material.category} / ${material.name}` : material.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="rounded-lg border border-slate-100 bg-slate-50/60 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black text-slate-600">顶层图</span>
                <span className="text-[10px] text-slate-400 font-bold">随机/指定/禁用</span>
              </div>
              <div className="flex gap-3">
                {[
                  { label: '随机', value: 'random' as const },
                  { label: '指定', value: 'specific' as const },
                  { label: '禁用', value: 'none' as const },
                ].map((item) => (
                  <label key={item.value} className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
                    <input
                      type="radio"
                      checked={topLayerMode === item.value}
                      onChange={() => setTopLayerMode(item.value)}
                      className="accent-orange-600"
                    />
                    {item.label}
                  </label>
                ))}
              </div>
              <select
                value={selectedTopLayerId ?? '__none__'}
                onChange={(e) => setSelectedTopLayerId(e.target.value === '__none__' ? null : e.target.value)}
                disabled={topLayerMode !== 'specific'}
                className="w-full px-2 py-1.5 rounded border border-slate-200 bg-white text-xs outline-none disabled:opacity-60"
              >
                <option value="__none__">不指定，回退随机</option>
                {topLayerMaterials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.name}
                  </option>
                ))}
              </select>
              {topLayerMode === 'specific' && selectedTopLayerMaterial && (
                <div className="rounded border border-slate-200 bg-white p-2 space-y-1.5">
                  <p className="text-[10px] text-slate-600 font-medium">{selectedTopLayerMaterial.name}</p>
                  {selectedTopLayerMaterial.url ? (
                    <div>
                      <p className="text-[10px] font-bold text-slate-500 mb-0.5">预览</p>
                      <div className="max-h-32 overflow-hidden rounded border border-slate-100">
                        <img
                          key={selectedTopLayerMaterial.id}
                          src={selectedTopLayerMaterial.thumbnail || selectedTopLayerMaterial.url}
                          alt=""
                          className="max-h-32 w-full object-contain bg-white"
                        />
                      </div>
                    </div>
                  ) : (
                    <p className="text-[10px] text-amber-600">无 URL，无法预览</p>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-100 bg-slate-50/60 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black text-slate-600">尾帧视频</span>
                <span className="text-[10px] text-slate-400 font-bold">随机/指定/禁用</span>
              </div>
              <div className="flex gap-3">
                {[
                  { label: '随机', value: 'random' as const },
                  { label: '指定', value: 'specific' as const },
                  { label: '禁用', value: 'none' as const },
                ].map((item) => (
                  <label key={item.value} className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
                    <input
                      type="radio"
                      checked={endFrameMode === item.value}
                      onChange={() => setEndFrameMode(item.value)}
                      className="accent-orange-600"
                    />
                    {item.label}
                  </label>
                ))}
              </div>
              <select
                value={selectedEndFrameId ?? '__none__'}
                onChange={(e) => setSelectedEndFrameId(e.target.value === '__none__' ? null : e.target.value)}
                disabled={endFrameMode !== 'specific'}
                className="w-full px-2 py-1.5 rounded border border-slate-200 bg-white text-xs outline-none disabled:opacity-60"
              >
                <option value="__none__">不指定，回退随机</option>
                {endFrameMaterials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.name}
                  </option>
                ))}
              </select>
              {endFrameMode === 'specific' && selectedEndFrameMaterial && (
                <div className="rounded border border-slate-200 bg-white p-2 space-y-1.5">
                  <p className="text-[10px] text-slate-600 font-medium">{selectedEndFrameMaterial.name}</p>
                  {selectedEndFrameMaterial.url ? (
                    <div>
                      <p className="text-[10px] font-bold text-slate-500 mb-0.5">预览</p>
                      <div className="overflow-hidden rounded border border-slate-100 bg-black/90 max-h-36">
                        <video
                          key={selectedEndFrameMaterial.id}
                          className="max-h-36 w-full object-contain"
                          controls
                          controlsList="nodownload"
                          src={selectedEndFrameMaterial.url}
                          preload="metadata"
                          playsInline
                        />
                      </div>
                    </div>
                  ) : (
                    <p className="text-[10px] text-amber-600">无 URL，无法预览</p>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-100 bg-slate-50/60 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-black text-slate-600">背景音乐</span>
                <span className="text-[10px] text-slate-400 font-bold">随机 / 指定</span>
              </div>
              <div className="flex gap-3">
                {[
                  { label: '随机', value: 'random' as const },
                  { label: '指定', value: 'specific' as const },
                ].map((item) => (
                  <label key={item.value} className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
                    <input
                      type="radio"
                      checked={bgmMode === item.value}
                      onChange={() => setBgmMode(item.value)}
                      className="accent-orange-600"
                    />
                    {item.label}
                  </label>
                ))}
              </div>
              <select
                value={selectedBgmId ?? '__none__'}
                onChange={(e) => setSelectedBgmId(e.target.value === '__none__' ? null : e.target.value)}
                disabled={bgmMode !== 'specific'}
                className="w-full px-2 py-1.5 rounded border border-slate-200 bg-white text-xs outline-none disabled:opacity-60"
              >
                <option value="__none__">不指定，回退随机</option>
                {bgmMaterialsByCategory.map(([category, items]) => (
                  <optgroup key={category} label={category}>
                    {items.map((material) => (
                      <option key={material.id} value={material.id}>
                        {material.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {batchProduceState.message && (
        <div className={`rounded-lg border px-4 py-3 text-xs font-bold ${
          batchProduceState.status === 'failed'
            ? 'border-rose-200 bg-rose-50 text-rose-600'
            : batchProduceState.status === 'done'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
              : 'border-orange-200 bg-orange-50 text-orange-700'
        }`}>
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-1">
              <span>{batchProduceState.message}</span>
              <div className="text-[10px] opacity-80">
                当前策略：{batchChapterStrategyLabel(batchProduceState.chapterStrategy)}
                {typeof batchProduceState.estimatedVideoTotal === 'number' && batchProduceState.estimatedVideoTotal > 0
                  ? ` · 预计最多 ${batchProduceState.estimatedVideoTotal} 条成片`
                  : ''}
              </div>
            </div>
            {(batchProduceState.status === 'submitting' || batchProduceState.status === 'running') && (
              <span className="font-mono">
                {batchProduceState.submitted}/{batchProduceState.total}
              </span>
            )}
          </div>
          {(batchProduceState.status === 'submitting' || batchProduceState.status === 'running') && (
            <div className="mt-2 h-1.5 rounded-full bg-white overflow-hidden">
              <div className="h-full bg-orange-500 transition-all" style={{ width: `${batchProgress}%` }} />
            </div>
          )}
        </div>
      )}

      {aiRewriteState.message && (
        <div className={`rounded-lg border px-4 py-3 text-xs font-bold ${
          aiRewriteState.status === 'failed'
            ? 'border-rose-200 bg-rose-50 text-rose-600'
            : aiRewriteState.status === 'done'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
              : 'border-violet-200 bg-violet-50 text-violet-700'
        }`}>
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-1">
              <span>{aiRewriteState.message}</span>
              {aiRewriteState.templateName && (
                <div className="text-[10px] opacity-80">模板：{aiRewriteState.templateName}</div>
              )}
            </div>
            {(aiRewriteState.status === 'submitting' || aiRewriteState.status === 'running') && (
              <span className="font-mono">
                {aiRewriteState.completed}/{aiRewriteState.total}
              </span>
            )}
          </div>
          {(aiRewriteState.status === 'submitting' || aiRewriteState.status === 'running') && (
            <div className="mt-2 h-1.5 rounded-full bg-white overflow-hidden">
              <div className="h-full bg-violet-500 transition-all" style={{ width: `${aiRewriteState.progress}%` }} />
            </div>
          )}
        </div>
      )}

      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden shadow-[0_2px_12px_-4px_rgba(0,0,0,0.05)]">
        <div className="overflow-x-auto scrollbar-thin scrollbar-thumb-slate-200 scrollbar-track-transparent pb-3">
          <table className="w-full text-left border-collapse min-w-[1180px]">
            <thead>
              <tr className="text-[11px] text-slate-500 font-bold bg-[#f8f9fb] border-b border-slate-200/60">
                <th className="px-5 py-3.5 w-10">
                  <input type="checkbox" checked={isAllSelected} onChange={toggleSelectAll} />
                </th>
                <th className="px-5 py-3.5 whitespace-nowrap">入库时间</th>
                <th className="px-5 py-3.5 whitespace-nowrap">上架日期</th>
                <th className="px-5 py-3.5 whitespace-nowrap">书籍ID</th>
                <th className="px-5 py-3.5">书名</th>
                <th className="px-5 py-3.5 whitespace-nowrap">IAP推荐ID</th>
                <th className="px-5 py-3.5">作者</th>
                <th className="px-5 py-3.5 whitespace-nowrap">字数（万字）</th>
                <th className="px-5 py-3.5 whitespace-nowrap">当前状态</th>
                <th className="px-4 py-3.5 w-[140px]">内容分类</th>
                <th className="px-4 py-3.5 w-[172px] text-center whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100/80">
              {pagedBooks.map((book) => (
                <tr
                  key={book.id}
                  className={`hover:bg-slate-50/50 transition-colors group ${selectedIds.has(book.id) ? 'bg-blue-50/30' : ''}`}
                  onClick={() => toggleSelectOne(book.id)}
                >
                  <td className="px-5 py-4" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selectedIds.has(book.id)} onChange={() => toggleSelectOne(book.id)} />
                  </td>
                  <td className="px-5 py-4 whitespace-nowrap text-[11px] text-slate-500 font-medium">{displayImportedAt(book)}</td>
                  <td className="px-5 py-4 whitespace-nowrap text-[11px] text-slate-500 font-medium">{displayShelfDate(book)}</td>
                  <td className="px-5 py-4 whitespace-nowrap text-[11px] text-slate-600 font-mono">{book.sourceId}</td>
                  <td className="px-5 py-4">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-[120px]">
                      <span className="font-bold text-slate-700 text-sm line-clamp-1">{book.title}</span>
                      {book.aiRewriteAppliedAt && (
                        <span
                          className="shrink-0 inline-flex items-center rounded px-1 py-0.5 text-[8px] font-extrabold tracking-wide border border-violet-300/80 bg-gradient-to-b from-violet-100 to-violet-200 text-violet-900 shadow-sm"
                          title={book.aiRewriteTemplateName ? `已生成 AI 改写版 · 模板 ${book.aiRewriteTemplateName} · ${book.aiRewriteAppliedAt}` : `已生成 AI 改写版 · ${book.aiRewriteAppliedAt}`}
                        >
                          AI改写
                        </span>
                      )}
                      {book.aiChapterPreprocessed && (
                        <span
                          className="shrink-0 inline-flex items-center rounded px-1 py-0.5 text-[8px] font-extrabold tracking-wide border border-amber-300/80 bg-gradient-to-b from-amber-100 to-amber-200 text-amber-900 shadow-sm"
                          title={book.aiChapterAppliedAt ? `已生成 AI 章节 sidecar · ${book.aiChapterAppliedAt}` : '已生成 AI 章节 sidecar'}
                        >
                          AI切章
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-5 py-4 whitespace-nowrap text-[11px] text-slate-500 font-medium">{book.iapId || '-'}</td>
                  <td className="px-4 py-4 whitespace-nowrap text-[11px] text-slate-600">{book.author}</td>
                  <td className="px-5 py-4 whitespace-nowrap text-[11px] text-slate-600 font-mono">{book.wordCount?.toFixed(2) || '0.00'}</td>
                  <td className="px-5 py-4 whitespace-nowrap">
                    <span className={`px-1.5 py-0.5 text-[10px] font-bold rounded ${
                      book.currentStatus === '已生成视频'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                        : book.currentStatus === '已预处理'
                          ? 'bg-amber-50 text-amber-700 border border-amber-100'
                          : 'bg-slate-100 text-slate-600'
                    }`}>
                      {book.currentStatus || '已入库'}
                    </span>
                  </td>
                  <td className="px-4 py-4 w-[140px] align-top">
                    <div className="space-y-1">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${
                          bookDisplayCategory(book) === '其他'
                            ? 'bg-slate-100 text-slate-600'
                            : 'bg-teal-50 text-teal-800 border border-teal-100'
                        }`}
                        title={book.primaryCategory || book.description || '无原始分类'}
                      >
                        {bookDisplayCategory(book)}
                      </span>
                      <div className="text-[9px] text-slate-400 line-clamp-2 break-words" title={book.primaryCategory || ''}>
                        {book.primaryCategory || '—'}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-4 w-[172px]" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-center gap-2 whitespace-nowrap">
                      <button
                        onClick={() =>
                          onGoToProduce?.({
                            bookName: book.title,
                            bookId: book.sourceId,
                            platform: getPlatformName(book.source),
                            styleCategory: bookDisplayCategory(book) === '其他' ? undefined : bookDisplayCategory(book),
                            rawCategoryText: book.primaryCategory || book.description || '',
                          })
                        }
                        className="shrink-0 whitespace-nowrap px-3 py-1 bg-blue-600 text-white rounded text-[10px] font-bold hover:bg-blue-700"
                      >
                        制作视频
                      </button>
                      <button
                        onClick={() => onViewNovelDetail?.(book.sourceId, book.title)}
                        className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded transition-all"
                      >
                        <Eye size={14} />
                      </button>
                      <button
                        type="button"
                        disabled={deletingBookId === book.id}
                        onClick={() => {
                          void handleDeleteBook(book);
                        }}
                        className="p-1.5 text-slate-300 hover:text-rose-500 hover:bg-rose-50 rounded transition-all disabled:cursor-not-allowed disabled:opacity-50"
                        title="从小说库删除"
                      >
                        {deletingBookId === book.id ? (
                          <RefreshCcw size={14} className="animate-spin" />
                        ) : (
                          <Trash2 size={14} />
                        )}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={11} className="py-24 text-center text-sm font-medium text-slate-400">
                    正在读取本地小说列表...
                  </td>
                </tr>
              )}
              {!isLoading && filteredBooks.length === 0 && allBooks.length > 0 && (
                <tr>
                  <td colSpan={11} className="py-24 text-center text-sm font-medium text-slate-400">
                    当前筛选条件下没有匹配书籍
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <ListPaginationFooter
          page={libraryPage}
          totalItems={filteredBooks.length}
          pageSize={LIST_PAGE_SIZE}
          onPageChange={setLibraryPage}
        />

        {filteredBooks.length === 0 && !isLoading && allBooks.length > 0 && (
          <div className="hidden" />
        )}

        {filteredBooks.length === 0 && !isLoading && allBooks.length === 0 && !error && (
          <div className="py-24 flex flex-col items-center justify-center text-slate-400 bg-slate-50/20">
            <div className="w-16 h-16 rounded-2xl bg-slate-100 flex items-center justify-center mb-4 text-slate-300">
              <BookOpen size={32} />
            </div>
            <p className="text-sm font-bold text-slate-500">暂无书籍</p>
          </div>
        )}
      </div>
    </div>
  );
}
