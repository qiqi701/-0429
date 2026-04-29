import React from 'react';
import {
  Search,
  Download,
  RefreshCw,
  Clock,
  BookOpen,
  ScanLine,
} from 'lucide-react';
import { TomatoNovel } from '../../types';
import { api } from '../../services/api';
import { sortByLatestTimeDesc, tomatoNovelRecencyMs } from '../../utils/listTimeSort';
import {
  FICTION_ALL_FILTER_VALUES,
  type FictionFilterValue,
  fictionFilterLabel,
  resolveFictionDisplayCategory,
} from '../../utils/fictionCategory';
import { WordCountFilterControl } from '../shared/WordCountFilterControl';
import {
  matchesWordCount,
  parseWordCountInput,
  WORD_COUNT_FILTERS,
  type WordCountFilterId,
} from '../../utils/wordCountFilters';
import { ListPaginationFooter, LIST_PAGE_SIZE } from '../shared/ListPaginationFooter';

type SourceFilter = 'All' | 'Fanqie' | 'QiMao';
type DateFilter = 'All' | 'Today';
type PendingSyncState = {
  source: SourceFilter;
  taskIds: string[];
  startedAt: number;
  baselineCounts: {
    Fanqie: number;
    QiMao: number;
  };
};

type SyncProgressState = {
  label: string;
  completed: number;
  total: number;
  percent: number;
  elapsedSec: number;
  isBackground: boolean;
  detail: string;
  sourceStates: Array<{
    label: string;
    status: 'pending' | 'running' | 'completed' | 'failed';
    progress: number;
    addedCount: number;
    progressUnit?: '本' | '页';
    scannedCount?: number;
    totalCount?: number;
    matchedCount?: number;
    writtenCount?: number;
  }>;
};

function formatLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function sourceLabel(source?: TomatoNovel['source']) {
  return source === 'QiMao' ? '七猫' : '番茄';
}

function sourceActionLabel(source: Exclude<SourceFilter, 'All'>) {
  return source === 'QiMao' ? '七猫' : '番茄';
}

function formatElapsed(seconds: number) {
  if (seconds < 60) return `${seconds} 秒`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
}

function inferSyncTaskLabel(taskTitle: string, fallback: string) {
  if (taskTitle.includes('七猫')) return '七猫';
  if (taskTitle.includes('番茄')) return '番茄';
  return fallback;
}

function countNovelsBySource(list: TomatoNovel[]) {
  return {
    Fanqie: list.filter((novel) => novel.source === 'Fanqie' || !novel.source).length,
    QiMao: list.filter((novel) => novel.source === 'QiMao').length,
  };
}

function getSourceVisualProgress(status: 'pending' | 'running' | 'completed' | 'failed', addedCount: number) {
  if (status === 'completed' || status === 'failed') return 100;
  if (status === 'running') return Math.min(72, 12 + addedCount * 8);
  return 6;
}

function parseObservedSyncProgress(logs?: string[]) {
  const text = Array.isArray(logs) ? logs.join('\n') : '';
  const matches = Array.from(
    text.matchAll(/\[进度\]\s*已扫\s*(\d+)\s*\/\s*(\d+)\s*(本|页)[，,]\s*命中\s*(\d+)\s*本[，,]\s*已写入\s*(\d+)\s*本/g),
  );
  if (matches.length === 0) return null;
  const last = matches[matches.length - 1];
  const scannedCount = Number(last[1] || 0);
  const totalCount = Number(last[2] || 0);
  const progressUnit = last[3] === '页' ? '页' : '本';
  const matchedCount = Number(last[4] || 0);
  const writtenCount = Number(last[5] || 0);
  if (!Number.isFinite(scannedCount) || !Number.isFinite(totalCount) || totalCount <= 0) {
    return null;
  }
  return { scannedCount, totalCount, progressUnit, matchedCount, writtenCount };
}

function buildDefaultQimaoScanParams(date: string) {
  return {
    date,
    channel: 'female' as const,
    minWordCount: 11500,
  };
}

export default function TomatoNovelLibrary({
  onGoToProduce,
}: {
  onGoToProduce: (data: {
    bookName: string;
    bookId: string;
    platform: string;
    styleCategory?: string;
    rawCategoryText?: string;
  }) => void;
}) {
  const [novels, setNovels] = React.useState<TomatoNovel[]>([]);
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());
  const [scanningSource, setScanningSource] = React.useState<SourceFilter | null>(null);
  const [isDownloading, setIsDownloading] = React.useState(false);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [targetDate, setTargetDate] = React.useState(formatLocalDate());
  const [sourceFilter, setSourceFilter] = React.useState<SourceFilter>('All');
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
  const [refreshMessage, setRefreshMessage] = React.useState<string | null>(null);
  const [pendingSync, setPendingSync] = React.useState<PendingSyncState | null>(null);
  const [syncProgress, setSyncProgress] = React.useState<SyncProgressState | null>(null);
  /** 单行「存小说库」提交中，避免与全表 isLoading 混淆 */
  const [savingToLibraryId, setSavingToLibraryId] = React.useState<string | null>(null);
  const [monitorPage, setMonitorPage] = React.useState(1);

  const commitWordCountFilter = React.useCallback(
    (preset: WordCountFilterId, minStr: string, maxStr: string, maxUnlimited: boolean) => {
      const nextMin = minStr.trim();
      const nextMax = maxUnlimited ? '' : maxStr.trim();
      const minValue = parseWordCountInput(nextMin);
      const maxValue = parseWordCountInput(nextMax);
      if (minValue != null && maxValue != null && minValue > maxValue) {
        setWordCountFilterError('最小字数不能大于最大字数');
        return;
      }
      setWordCountFilterError(null);
      setWordCountFilter(preset);
      setCustomWordMin(nextMin);
      setCustomWordMax(nextMax);
    },
    [],
  );

  const applyWordCountFilter = React.useCallback(() => {
    commitWordCountFilter(draftWordCountFilter, draftWordMin, draftWordMax, draftWordMaxUnlimited);
  }, [commitWordCountFilter, draftWordCountFilter, draftWordMax, draftWordMaxUnlimited, draftWordMin]);

  const appliedWordRangeText = React.useMemo(() => {
    const minValue = parseWordCountInput(customWordMin);
    const maxValue = parseWordCountInput(customWordMax);
    if (minValue != null && maxValue != null) {
      return `${minValue} - ${maxValue} 字`;
    }
    if (minValue != null) {
      return `${minValue} 字以上`;
    }
    if (maxValue != null) {
      return `${maxValue} 字以下`;
    }
    if (wordCountFilter !== 'All') {
      return (
        WORD_COUNT_FILTERS.find((row) => row.id === wordCountFilter)?.label || String(wordCountFilter)
      );
    }
    return '全部字数';
  }, [customWordMax, customWordMin, wordCountFilter]);

  const hasActiveDisplayFilters = React.useMemo(
    () =>
      sourceFilter !== 'All' ||
      dateFilter !== 'All' ||
      fictionFilter !== 'All' ||
      wordCountFilter !== 'All' ||
      Boolean(searchQuery.trim()) ||
      Boolean(customWordMin.trim()) ||
      Boolean(customWordMax.trim()),
    [sourceFilter, dateFilter, fictionFilter, wordCountFilter, searchQuery, customWordMin, customWordMax],
  );

  const loadNovels = React.useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) {
      setIsLoading(true);
    }
    try {
      const data = await api.getNovelMonitorBooks({ date: targetDate });
      setNovels(data);
      setError(null);
    } catch (err) {
      setNovels([]);
      setError(err instanceof Error ? err.message : '无法连接本地 API');
    } finally {
      if (!options?.silent) {
        setIsLoading(false);
      }
    }
  }, [targetDate]);

  const refreshNovelsSilently = React.useCallback(async () => {
    try {
      const data = await api.getNovelMonitorBooks({ date: targetDate });
      setNovels(data);
      setError(null);
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法连接本地 API');
      return null;
    }
  }, [targetDate]);

  React.useEffect(() => {
    loadNovels();
  }, [loadNovels]);

  React.useEffect(() => {
    if (!pendingSync) return;

    let isCancelled = false;
    let hasReleasedForeground = false;
    const foregroundHoldMs = 20000;

    const syncTargetLabel = pendingSync.source === 'All'
      ? '番茄和七猫'
      : sourceActionLabel(pendingSync.source);

    const releaseForeground = () => {
      if (hasReleasedForeground || isCancelled) return;
      hasReleasedForeground = true;
      setScanningSource((current) => (current === pendingSync.source ? null : current));
      setRefreshMessage(`${syncTargetLabel}同步仍在后台执行，完成后会自动刷新列表。`);
    };

    const pollTaskProgress = async () => {
      try {
        const tasks = await api.getRuntimeTasks({ ids: pendingSync.taskIds });
        if (isCancelled) return;

        const matchedTasks = pendingSync.taskIds
          .map((taskId) => tasks.find((task) => task.id === taskId))
          .filter((task): task is NonNullable<typeof task> => Boolean(task));
        const completedTasks = matchedTasks.filter((task) => task.status === 'Completed' || task.status === 'Failed');
        const failedTasks = matchedTasks.filter((task) => task.status === 'Failed');
        const elapsedSec = Math.max(1, Math.round((Date.now() - pendingSync.startedAt) / 1000));
        const isBackground = Date.now() - pendingSync.startedAt >= foregroundHoldMs;
        const latestNovels = await refreshNovelsSilently();
        if (isCancelled) return;
        const displayNovels = latestNovels || [];
        const currentCounts = countNovelsBySource(displayNovels);
        const sourceStates = pendingSync.taskIds.map((taskId, index) => {
          const task = matchedTasks.find((item) => item.id === taskId);
          const fallbackLabel =
            pendingSync.source === 'All'
              ? index === 0
                ? '番茄'
                : '七猫'
              : syncTargetLabel;
          const sourceKey = fallbackLabel === '七猫' ? 'QiMao' : 'Fanqie';
          const addedCount = Math.max(0, currentCounts[sourceKey] - pendingSync.baselineCounts[sourceKey]);
          if (!task) {
            return {
              label: fallbackLabel,
              status: 'pending' as const,
              progress: getSourceVisualProgress('pending', addedCount),
              addedCount,
            };
          }
          const observed = parseObservedSyncProgress(task.logs);
          const nextStatus =
            task.status === 'Completed'
              ? 'completed'
              : task.status === 'Failed'
                ? 'failed'
                : task.status === 'Rendering'
                  ? 'running'
                  : 'pending';
          const observedProgress =
            observed && observed.totalCount > 0
              ? Math.round((observed.scannedCount / observed.totalCount) * 100)
              : undefined;
          return {
            label: inferSyncTaskLabel(task.title, fallbackLabel),
            status: nextStatus,
            progress:
              nextStatus === 'running'
                ? Math.max(
                    getSourceVisualProgress(nextStatus, addedCount),
                    observedProgress ?? 0,
                    Number(task.progress || 0),
                  )
                : getSourceVisualProgress(nextStatus, addedCount),
            addedCount,
            progressUnit: observed?.progressUnit,
            scannedCount: observed?.scannedCount,
            totalCount: observed?.totalCount,
            matchedCount: observed?.matchedCount,
            writtenCount: observed?.writtenCount,
          };
        });
        const percent = Math.round(
          sourceStates.reduce((sum, item) => sum + item.progress, 0) /
            Math.max(1, sourceStates.length),
        );

        if (
          matchedTasks.length === pendingSync.taskIds.length &&
          completedTasks.length === pendingSync.taskIds.length
        ) {
          setPendingSync(null);
          setSyncProgress(null);
          setScanningSource(null);

          if (failedTasks.length > 0) {
            setError(
              `刷新完成，但部分来源同步失败：${failedTasks
                .map((task) => `${task.title}：${task.failureCode || '执行失败'}`)
                .join('；')}`,
            );
            setRefreshMessage('部分同步完成，列表已更新为当前可读取的最新数据。');
            return;
          }

          setError(null);
          const fanqieCount = currentCounts.Fanqie;
          const qimaoCount = currentCounts.QiMao;
          const addedFanqie = Math.max(0, fanqieCount - pendingSync.baselineCounts.Fanqie);
          const addedQimao = Math.max(0, qimaoCount - pendingSync.baselineCounts.QiMao);
          const addedTotal = addedFanqie + addedQimao;
          const filterHint = hasActiveDisplayFilters ? ' 当前列表仍受筛选条件影响。' : '';
          if (addedTotal === 0) {
            setRefreshMessage(
              `已完成 ${targetDate} 的${syncTargetLabel}同步，但本次未发现新增数据。当前接口数据：番茄 ${fanqieCount} 本，七猫 ${qimaoCount} 本。${filterHint}`.trim(),
            );
          } else {
            setRefreshMessage(
              `已同步 ${targetDate} 的${syncTargetLabel}最新上架数据，本次新增 ${addedTotal} 本（番茄 +${addedFanqie}，七猫 +${addedQimao}）。当前接口数据：番茄 ${fanqieCount} 本，七猫 ${qimaoCount} 本。${filterHint}`.trim(),
            );
          }
          return;
        }
        const syncedFanqieCount = currentCounts.Fanqie;
        const syncedQimaoCount = currentCounts.QiMao;
        const sourceDetailText = sourceStates
          .map((item) => {
            if (item.totalCount && item.totalCount > 0) {
              return `${item.label} 已扫 ${item.scannedCount}/${item.totalCount}${item.progressUnit || '本'}，已写入 ${item.writtenCount ?? 0} 本，列表已显示 ${item.label === '七猫' ? syncedQimaoCount : syncedFanqieCount} 本`;
            }
            return `${item.label} 列表已显示 ${item.label === '七猫' ? syncedQimaoCount : syncedFanqieCount} 本`;
          })
          .join('；');

        const progressText = `已完成 ${completedTasks.length}/${pendingSync.taskIds.length}`;
        setSyncProgress({
          label: syncTargetLabel,
          completed: completedTasks.length,
          total: pendingSync.taskIds.length,
          percent,
          elapsedSec,
          isBackground,
          detail: isBackground
            ? `${syncTargetLabel}同步已转到后台继续执行，列表会持续补进已扫到的数据。${sourceDetailText}。`
            : `正在拉取 ${targetDate} 的${syncTargetLabel}最新上架数据，列表会边扫边更新。${sourceDetailText}。`,
          sourceStates,
        });
        if (Date.now() - pendingSync.startedAt >= foregroundHoldMs) {
          releaseForeground();
          setRefreshMessage(`${syncTargetLabel}同步仍在后台执行（${progressText}），${sourceDetailText}。`);
          return;
        }

        setRefreshMessage(`正在同步${syncTargetLabel}最新上架数据（${progressText}），${sourceDetailText}。`);
      } catch {
        if (isCancelled) return;
        releaseForeground();
        setSyncProgress({
          label: syncTargetLabel,
          completed: 0,
          total: pendingSync.taskIds.length,
          percent: 15,
          elapsedSec: Math.max(1, Math.round((Date.now() - pendingSync.startedAt) / 1000)),
          isBackground: true,
          detail: '暂时没读到最新进度，但后台任务还会继续执行；如果有新数据写入，列表仍会在下轮轮询时补进来。',
          sourceStates: pendingSync.taskIds.map((_, index) => ({
            label:
              pendingSync.source === 'All'
                ? index === 0
                  ? '番茄'
                  : '七猫'
                : syncTargetLabel,
            status: 'running',
            progress: 15,
            addedCount: 0,
          })),
        });
        setRefreshMessage(`${syncTargetLabel}同步仍在后台执行，暂时无法读取进度，完成后会自动刷新列表。`);
      }
    };

    const foregroundTimer = window.setTimeout(releaseForeground, foregroundHoldMs);
    void pollTaskProgress();
    const timer = window.setInterval(() => {
      void pollTaskProgress();
    }, 3000);

    return () => {
      isCancelled = true;
      window.clearTimeout(foregroundTimer);
      window.clearInterval(timer);
    };
  }, [loadNovels, pendingSync, targetDate]);

  React.useEffect(() => {
    if (!pendingSync) {
      setSyncProgress(null);
      return;
    }
    const timer = window.setInterval(() => {
      setSyncProgress((current) =>
        current
          ? {
              ...current,
              elapsedSec: Math.max(1, Math.round((Date.now() - pendingSync.startedAt) / 1000)),
            }
          : current,
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pendingSync]);

  const displayCategory = React.useCallback((novel: TomatoNovel) => {
    return resolveFictionDisplayCategory(novel.categoryText, novel.name);
  }, []);

  const filteredNovels = React.useMemo(() => {
    const list = novels.filter((novel) => {
      const displayDate = String(novel.onShelfTime || novel.firstSeen || '');
      const matchesSearch =
        novel.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        novel.author.toLowerCase().includes(searchQuery.toLowerCase()) ||
        novel.id.includes(searchQuery);
      const isToday = displayDate.startsWith(targetDate);
      const matchesSource =
        sourceFilter === 'All' || novel.source === sourceFilter || (sourceFilter === 'Fanqie' && !novel.source);
      const matchesDate = dateFilter === 'All' || isToday;
      const matchesWord = matchesWordCount(novel.wordCount, wordCountFilter, customWordMin, customWordMax);
      const cat = displayCategory(novel);
      const matchesFiction = fictionFilter === 'All' || cat === fictionFilter;
      return matchesSearch && matchesSource && matchesDate && matchesWord && matchesFiction;
    });
    return sortByLatestTimeDesc(list, tomatoNovelRecencyMs);
  }, [novels, searchQuery, targetDate, sourceFilter, dateFilter, wordCountFilter, customWordMin, customWordMax, fictionFilter, displayCategory]);

  React.useEffect(() => {
    setMonitorPage(1);
  }, [searchQuery, targetDate, sourceFilter, dateFilter, wordCountFilter, customWordMin, customWordMax, fictionFilter]);

  const monitorTotalPages = Math.max(1, Math.ceil(filteredNovels.length / LIST_PAGE_SIZE));
  const monitorSafePage = Math.min(monitorPage, monitorTotalPages);
  const pagedNovels = filteredNovels.slice(
    (monitorSafePage - 1) * LIST_PAGE_SIZE,
    monitorSafePage * LIST_PAGE_SIZE,
  );

  React.useEffect(() => {
    if (monitorPage !== monitorSafePage) setMonitorPage(monitorSafePage);
  }, [monitorPage, monitorSafePage]);

  const handleScan = async (source: Exclude<SourceFilter, 'All'>) => {
    setScanningSource(source);
    setError(null);
    setSelectedIds(new Set());
    setSourceFilter(source);
    setDateFilter('Today');
    setRefreshMessage(`正在同步${sourceActionLabel(source)} ${targetDate} 的最新上架数据...`);

    try {
      const startedTask = source === 'Fanqie'
        ? await api.scanTomato()
        : await api.scanQimao(buildDefaultQimaoScanParams(targetDate));

      setPendingSync({
        source,
        taskIds: [startedTask.id],
        startedAt: Date.now(),
        baselineCounts: countNovelsBySource(novels),
      });
      setSyncProgress({
        label: sourceActionLabel(source),
        completed: 0,
        total: 1,
        percent: 8,
        elapsedSec: 0,
        isBackground: false,
        detail: `正在提交并启动${sourceActionLabel(source)}扫描任务，稍后会自动读取实时进度。`,
        sourceStates: [{ label: sourceActionLabel(source), status: 'pending', progress: 8, addedCount: 0 }],
      });
      setRefreshMessage(`已提交${sourceActionLabel(source)}扫描任务，正在同步最新结果...`);
    } catch (err) {
      setRefreshMessage(null);
      setError(err instanceof Error ? err.message : '扫描任务提交失败');
      setPendingSync(null);
      setSyncProgress(null);
    } finally {
      if (!pendingSync) {
        setScanningSource(null);
      }
    }
  };

  const handleRefreshData = async () => {
    setScanningSource('All');
    setError(null);
    setRefreshMessage('正在同步番茄和七猫最新上架数据...');

    try {
      const results = await Promise.allSettled([
        api.scanTomato(),
        api.scanQimao(buildDefaultQimaoScanParams(targetDate)),
      ]);

      const startedTasks = [];
      const submitErrors: string[] = [];

      for (const result of results) {
        if (result.status === 'fulfilled') {
          startedTasks.push(result.value);
        } else {
          submitErrors.push(result.reason instanceof Error ? result.reason.message : '任务提交失败');
        }
      }

      if (startedTasks.length === 0) {
        throw new Error(submitErrors[0] || '刷新同步失败');
      }

      setPendingSync({
        source: 'All',
        taskIds: startedTasks.map((task) => task.id),
        startedAt: Date.now(),
        baselineCounts: countNovelsBySource(novels),
      });
      setSyncProgress({
        label: '番茄和七猫',
        completed: 0,
        total: startedTasks.length,
        percent: 8,
        elapsedSec: 0,
        isBackground: false,
        detail: '已提交同步任务，正在分别启动番茄和七猫扫描，完成后会自动刷新当前列表。',
        sourceStates: startedTasks.map((task) => ({
          label: inferSyncTaskLabel(task.title, '来源任务'),
          status: 'pending',
          progress: 8,
          addedCount: 0,
        })),
      });
      setRefreshMessage(
        submitErrors.length > 0
          ? `已提交可用同步任务，后台会继续处理，其余来源提交失败：${submitErrors.join('；')}`
          : '已提交同步任务，正在同步番茄和七猫最新上架数据...',
      );
    } catch (err) {
      setRefreshMessage(null);
      setError(err instanceof Error ? err.message : '刷新同步失败');
      setPendingSync(null);
      setSyncProgress(null);
    } finally {
      if (!pendingSync) {
        setScanningSource(null);
      }
    }
  };

  const handleBatchDownload = async () => {
    const selectedList = filteredNovels.filter((novel) => selectedIds.has(novel.id));
    const toDownload =
      selectedList.length > 0
        ? selectedList.filter((novel) => novel.downloadStatus === 'None')
        : filteredNovels.filter((novel) => novel.downloadStatus === 'None');

    if (toDownload.length === 0) {
      alert(selectedIds.size > 0 ? '选中的书籍已在小说库或正在处理中。' : '没有需要放到小说库的新书。');
      return;
    }

    setIsDownloading(true);
    try {
      const r = await api.importNovelsToLibrary({
        books: toDownload.map((novel) => ({
          id: novel.id,
          bookId: novel.sourceBookId || novel.id,
          sourceBookId: novel.sourceBookId,
          bookName: novel.name,
          name: novel.name,
          source: novel.source || 'Fanqie',
          onShelfTime: novel.onShelfTime,
        })),
      });
      setSelectedIds(new Set());
      if (r.tasks?.length) {
        alert('已提交放到小说库。七猫会立即写入；番茄已启动下载任务，完成后会出现在小说库（可在「任务」里看进度）。');
      } else {
        alert('已放入小说库。');
      }
      await loadNovels({ silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '放到小说库失败';
      setError(msg);
      alert(`存库失败：${msg}\n\n请确认已运行 npm run api，且用开发/预览地址打开（不要 file://）。`);
    } finally {
      setIsDownloading(false);
    }
  };

  const importOneNovelToLibrary = React.useCallback(
    async (novel: TomatoNovel) => {
      if (novel.downloadStatus === 'Downloaded' || savingToLibraryId !== null) {
        return;
      }
      const rawId = String(novel.sourceBookId || novel.id || '').trim();
      if (!rawId) {
        const msg = '该书缺少书籍 ID，无法存库。';
        setError(msg);
        window.alert(msg);
        return;
      }
      setError(null);
      setSavingToLibraryId(novel.id);
      setSelectedIds(new Set([novel.id]));
      try {
        const r = await api.importNovelsToLibrary({
          books: [
            {
              id: novel.id,
              bookId: rawId,
              sourceBookId: novel.sourceBookId,
              bookName: novel.name,
              name: novel.name,
              source: novel.source === 'QiMao' ? 'QiMao' : 'Fanqie',
              onShelfTime: novel.onShelfTime,
            },
          ],
        });
        if (r.tasks?.length) {
          window.alert('已提交番茄正文下载任务。完成后会写入小说库；本页状态会稍后更新，也可在「任务」里看进度。');
        } else if (r.imported > 0) {
          window.alert(`已写入小说库（${r.imported} 本）。`);
        } else {
          window.alert('已处理。');
        }
        await loadNovels({ silent: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '放到小说库失败';
        setError(msg);
        window.alert(`存库失败：${msg}\n\n请确认已运行 npm run api，且用开发/预览地址打开（不要 file://）。`);
      } finally {
        setSavingToLibraryId(null);
      }
    },
    [loadNovels, savingToLibraryId],
  );

  const isAllSelected = React.useMemo(
    () => pagedNovels.length > 0 && pagedNovels.every((novel) => selectedIds.has(novel.id)),
    [pagedNovels, selectedIds],
  );

  const sourceCounts = React.useMemo(
    () => ({
      Fanqie: novels.filter((novel) => novel.source === 'Fanqie' || !novel.source).length,
      QiMao: novels.filter((novel) => novel.source === 'QiMao').length,
    }),
    [novels],
  );

  const toggleSelectAll = () => {
    const idsOnPage = pagedNovels.map((n) => n.id);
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

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-orange-50 flex items-center justify-center text-orange-600">
            <BookOpen size={24} />
          </div>
          <div>
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">监控新书</p>
            <p className="text-xl font-bold text-slate-800">{novels.length}</p>
          </div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-blue-50 flex items-center justify-center text-blue-600">
            <Clock size={24} />
          </div>
          <div>
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">今日新书</p>
            <p className="text-xl font-bold text-slate-800">
              {novels.filter((novel) => String(novel.onShelfTime || novel.firstSeen || '').startsWith(targetDate)).length}
            </p>
          </div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-emerald-50 flex items-center justify-center text-emerald-600">
            <BookOpen size={24} />
          </div>
          <div>
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">番茄来源</p>
            <p className="text-xl font-bold text-slate-800">{sourceCounts.Fanqie}</p>
          </div>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-violet-50 flex items-center justify-center text-violet-600">
            <BookOpen size={24} />
          </div>
          <div>
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">七猫来源</p>
            <p className="text-xl font-bold text-slate-800">{sourceCounts.QiMao}</p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex flex-col gap-4">
        <div className="flex flex-wrap lg:flex-nowrap lg:items-center gap-2">
          <div className="relative w-full sm:w-64 shrink-0">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
            <input
              type="text"
              placeholder="搜索书名、作者或书籍 ID"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-blue-500/20"
            />
          </div>
          <input
            type="date"
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value)}
            className="px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none"
          />
          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value as SourceFilter)}
            className="px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none"
          >
            <option value="All">全部来源</option>
            <option value="Fanqie">番茄</option>
            <option value="QiMao">七猫</option>
          </select>
          <select
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value as DateFilter)}
            className="px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none"
          >
            <option value="All">全部日期</option>
            <option value="Today">仅看所选日期</option>
          </select>
          <WordCountFilterControl
            value={draftWordCountFilter}
            onChange={(next) => {
              setDraftWordCountFilter(next);
              commitWordCountFilter(next, draftWordMin, draftWordMax, draftWordMaxUnlimited);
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
            className="px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white min-w-[140px] shrink-0"
            title="内容分类"
            aria-label="内容分类"
          >
            <option value="All">全部分类</option>
            {FICTION_ALL_FILTER_VALUES.filter((v) => v !== 'All').map((v) => (
              <option key={v} value={v}>
                {fictionFilterLabel(v)}
              </option>
            ))}
          </select>

          <button
            onClick={() => handleScan('Fanqie')}
            disabled={Boolean(scanningSource)}
            className="px-3 py-2 bg-slate-900 text-white rounded-lg text-xs font-bold hover:bg-slate-800 disabled:opacity-60 flex items-center gap-1.5 whitespace-nowrap"
          >
            <ScanLine size={14} className={scanningSource === 'Fanqie' ? 'animate-spin' : ''} />
            {scanningSource === 'Fanqie' ? '同步中...' : '番茄新书'}
          </button>
          <button
            onClick={() => handleScan('QiMao')}
            disabled={Boolean(scanningSource)}
            className="px-3 py-2 bg-violet-600 text-white rounded-lg text-xs font-bold hover:bg-violet-700 disabled:opacity-60 flex items-center gap-1.5 whitespace-nowrap"
          >
            <ScanLine size={14} className={scanningSource === 'QiMao' ? 'animate-spin' : ''} />
            {scanningSource === 'QiMao' ? '同步中...' : '七猫新书'}
          </button>
          <button
            onClick={handleBatchDownload}
            disabled={isDownloading || novels.length === 0}
            className="px-3 py-2 bg-blue-600 text-white rounded-lg text-xs font-bold hover:bg-blue-700 disabled:opacity-60 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download size={14} />
            {isDownloading ? '提交中...' : '存小说库'}
          </button>
          <button
            onClick={handleRefreshData}
            disabled={Boolean(scanningSource)}
            className="px-3 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-bold hover:bg-slate-50 disabled:opacity-60 flex items-center gap-1.5 whitespace-nowrap"
          >
            <RefreshCw size={14} className={scanningSource === 'All' ? 'animate-spin' : ''} />
            {scanningSource === 'All' ? '同步中...' : '全量新书'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-400">
          <BookOpen size={13} />
          当前共 {filteredNovels.length} 本，当前分类：{fictionFilterLabel(fictionFilter)}，当前字数范围：{appliedWordRangeText}。
          {wordCountFilterError && <span className="text-rose-500">{wordCountFilterError}</span>}
        </div>

        {error && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-700">
            本地小说接口异常：{error}
          </div>
        )}

        {refreshMessage && (
          <div className={`rounded-lg border px-4 py-3 ${
            scanningSource
              ? 'border-blue-200 bg-blue-50 text-blue-700'
              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
          }`}>
            <div className="text-xs font-bold">{refreshMessage}</div>
            {syncProgress && (
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="font-bold">{syncProgress.label}</span>
                    <span className="rounded-full bg-white/70 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                      已耗时 {formatElapsed(syncProgress.elapsedSec)}
                    </span>
                    {syncProgress.isBackground && (
                      <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-[10px] font-bold text-white">
                        后台继续执行
                      </span>
                    )}
                  </div>
                  <span className="font-bold text-slate-700">
                    {syncProgress.completed}/{syncProgress.total} 来源已完成
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-white/80">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      syncProgress.isBackground ? 'bg-emerald-500' : 'bg-blue-500'
                    }`}
                    style={{ width: `${Math.max(6, Math.min(syncProgress.percent, 100))}%` }}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  {syncProgress.sourceStates.map((item) => (
                    <span
                      key={item.label}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                        item.status === 'completed'
                          ? 'bg-emerald-100 text-emerald-700'
                          : item.status === 'failed'
                            ? 'bg-rose-100 text-rose-700'
                            : item.status === 'running'
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      <span>{item.label}</span>
                      <span>
                        {item.status === 'completed'
                          ? item.addedCount > 0
                            ? `已完成 · +${item.addedCount} 本`
                            : '已完成'
                          : item.status === 'failed'
                            ? '失败'
                            : item.status === 'running'
                              ? item.totalCount && item.totalCount > 0
                                ? `同步中 · ${item.scannedCount}/${item.totalCount}${item.progressUnit || '本'}`
                                : item.addedCount > 0
                                  ? `同步中 · +${item.addedCount} 本`
                                  : '同步中'
                              : '排队中'}
                      </span>
                    </span>
                  ))}
                </div>
                <p className="text-[11px] font-medium leading-relaxed text-slate-600">
                  {syncProgress.detail}
                </p>
              </div>
            )}
          </div>
        )}

        {!error && !isLoading && novels.length === 0 && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-sm text-slate-500">
            本地接口已连接，但当前没有可展示的小说数据。
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[1240px]">
            <thead>
              <tr className="text-[11px] text-slate-500 font-bold bg-slate-50 border-b border-slate-200/60">
                <th className="px-4 py-3 w-10">
                  <input type="checkbox" checked={isAllSelected} onChange={toggleSelectAll} />
                </th>
                <th className="px-4 py-3">来源</th>
                <th className="px-4 py-3 w-[100px]">内容分类</th>
                <th className="px-4 py-3">书籍 ID</th>
                <th className="px-4 py-3">书名</th>
                <th className="px-4 py-3">作者</th>
                <th className="px-4 py-3">字数</th>
                <th className="px-4 py-3">上架时间</th>
                <th className="px-4 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pagedNovels.map((novel) => (
                <tr key={novel.id} className={selectedIds.has(novel.id) ? 'bg-blue-50/30' : 'hover:bg-slate-50/50'}>
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(novel.id)}
                      onChange={() => toggleSelectOne(novel.id)}
                    />
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{sourceLabel(novel.source)}</td>
                  <td className="px-4 py-3 align-top w-[100px]">
                    <div className="space-y-1">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${
                          displayCategory(novel) === '其他'
                            ? 'bg-slate-100 text-slate-600'
                            : 'bg-teal-50 text-teal-800 border border-teal-100'
                        }`}
                        title={novel.categoryText || '无分类'}
                      >
                        {displayCategory(novel)}
                      </span>
                      <div className="text-[9px] text-slate-400 line-clamp-2 break-words" title={novel.categoryText}>
                        {novel.categoryText || '—'}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs font-mono text-slate-500">{novel.sourceBookId || novel.id}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-bold text-slate-700 line-clamp-2">{novel.name}</span>
                      {novel.downloadStatus === 'Downloaded' && novel.aiChapterPreprocessed && (
                        <span
                          className="shrink-0 inline-flex items-center rounded px-1 py-0.5 text-[8px] font-extrabold tracking-wide border border-amber-300/80 bg-gradient-to-b from-amber-100 to-amber-200 text-amber-900 shadow-sm"
                          title={novel.aiChapterAppliedAt ? `已生成 AI 章节 sidecar · ${novel.aiChapterAppliedAt}` : '已生成 AI 章节 sidecar（小说库中该书 txt）'}
                        >
                          AI切章
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{novel.author}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{novel.wordCount}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{novel.onShelfTime || novel.firstSeen || '-'}</td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void importOneNovelToLibrary(novel);
                        }}
                        disabled={novel.downloadStatus === 'Downloaded' || savingToLibraryId !== null}
                        className="px-3 py-1 bg-blue-600 text-white rounded text-[10px] font-bold hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-500"
                      >
                        {savingToLibraryId === novel.id ? '提交中…' : '存小说库'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-sm text-slate-400">
                    正在读取本地小说数据...
                  </td>
                </tr>
              )}
              {!isLoading && filteredNovels.length === 0 && novels.length > 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-sm text-slate-400">
                    当前筛选条件下没有匹配的小说
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <ListPaginationFooter
          page={monitorPage}
          totalItems={filteredNovels.length}
          pageSize={LIST_PAGE_SIZE}
          onPageChange={setMonitorPage}
        />
      </div>
    </div>
  );
}
