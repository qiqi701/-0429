import React from 'react';
import { CalendarDays, Download, RefreshCcw, Search, ChevronDown, Trash2, PlayCircle, X } from 'lucide-react';
import { ProductionTask } from '../../types';
import { api } from '../../services/api';
import { parseListTimeMs, productionTaskRecencyMs } from '../../utils/listTimeSort';
import { ListPaginationFooter, LIST_PAGE_SIZE } from '../shared/ListPaginationFooter';

declare global {
  interface Window {
    showSaveFilePicker?: (options?: {
      suggestedName?: string;
      types?: Array<{
        description?: string;
        accept: Record<string, string[]>;
      }>;
    }) => Promise<{
      createWritable: () => Promise<{
        write: (data: Blob) => Promise<void>;
        close: () => Promise<void>;
      }>;
    }>;
    showDirectoryPicker?: () => Promise<{
      getFileHandle: (
        name: string,
        options?: { create?: boolean },
      ) => Promise<{
        createWritable: () => Promise<{
          write: (data: Blob) => Promise<void>;
          close: () => Promise<void>;
        }>;
      }>;
    }>;
  }
}

function sanitizeVideoFilename(name: string) {
  const normalized = String(name || '视频成片')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return `${normalized || '视频成片'}.mp4`;
}

type DateFilter = 'All' | 'Today' | 'Yesterday' | 'Last7' | 'Custom';

function formatLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function offsetDateText(offsetDays: number) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return formatLocalDate(date);
}

function taskDateText(task: ProductionTask) {
  const raw = task.completedAt || task.createdAt || '';
  const match = String(raw).match(/(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const ms = productionTaskRecencyMs(task);
  return ms > 0 ? formatLocalDate(new Date(ms)) : '';
}

function taskMatchesDateFilter(task: ProductionTask, filter: DateFilter, customDate: string) {
  if (filter === 'All') return true;
  const taskDate = taskDateText(task);
  if (!taskDate) return false;
  if (filter === 'Today') return taskDate === offsetDateText(0);
  if (filter === 'Yesterday') return taskDate === offsetDateText(-1);
  if (filter === 'Custom') return customDate ? taskDate === customDate : true;

  const taskMs = Math.max(parseListTimeMs(task.completedAt), parseListTimeMs(task.createdAt));
  if (!taskMs) return false;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - 6);
  return taskMs >= start.getTime();
}

function formatTaskElapsed(task: ProductionTask) {
  const elapsed = Number(task.elapsedMs);
  let ms = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
  if (!ms && task.completedAt && task.createdAt) {
    const start = parseListTimeMs(task.startedAt) || parseListTimeMs(task.createdAt);
    const end = parseListTimeMs(task.completedAt);
    if (start && end && end >= start) ms = end - start;
  }
  if (!ms) return task.status === 'Completed' ? '-' : '进行中';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min <= 0) return `${sec}秒`;
  if (min < 60) return `${min}分${String(sec).padStart(2, '0')}秒`;
  const hour = Math.floor(min / 60);
  return `${hour}小时${String(min % 60).padStart(2, '0')}分`;
}

export default function TaskList() {
  const [tasks, setTasks] = React.useState<ProductionTask[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [statusFilter, setStatusFilter] = React.useState('All');
  const [categoryFilter, setCategoryFilter] = React.useState('全部');
  const [dateFilter, setDateFilter] = React.useState<DateFilter>('All');
  const [customDate, setCustomDate] = React.useState('');
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [listPage, setListPage] = React.useState(1);
  const [expandedLogId, setExpandedLogId] = React.useState<string | null>(null);
  const [previewTask, setPreviewTask] = React.useState<ProductionTask | null>(null);
  const [downloadingIds, setDownloadingIds] = React.useState<string[]>([]);
  const [deletingIds, setDeletingIds] = React.useState<string[]>([]);

  const categories = React.useMemo(
    () => ['全部', ...Array.from(new Set(tasks.map((task) => task.category).filter(Boolean))).sort()],
    [tasks],
  );

  const loadTasks = React.useCallback(async (opts?: { showLoading?: boolean }) => {
    const showLoading = opts?.showLoading !== false;
    if (showLoading) setIsLoading(true);
    try {
      const data = await api.getVideoTasks();
      setTasks(data);
      setError(null);
    } catch (err) {
      setTasks([]);
      setError(err instanceof Error ? err.message : '无法连接本地 API');
    } finally {
      if (showLoading) setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadTasks({ showLoading: true });
  }, [loadTasks]);

  /* 优先 SSE 推送；不可用时对进行中任务做低频轮询兜底 */
  React.useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/runtime/stream');
    const tick = () => void loadTasks({ showLoading: false });
    es.addEventListener('tasks', tick);
    es.addEventListener('ready', tick);
    es.addEventListener('ping', tick);
    return () => {
      es.close();
    };
  }, [loadTasks]);

  React.useEffect(() => {
    const hasActiveTasks = tasks.some((task) => task.status === 'Pending' || task.status === 'Rendering');
    if (!hasActiveTasks) return;
    if (typeof EventSource !== 'undefined') {
      return;
    }
    const timer = window.setInterval(() => void loadTasks({ showLoading: false }), 8000);
    return () => window.clearInterval(timer);
  }, [loadTasks, tasks]);

  const filteredTasks = React.useMemo(() => {
    return tasks
      .filter((task) => {
        const matchesStatus = statusFilter === 'All' || task.status === statusFilter;
        const matchesCategory = categoryFilter === '全部' || task.category === categoryFilter;
        const matchesDate = taskMatchesDateFilter(task, dateFilter, customDate);
        const matchesSearch =
          task.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          task.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
          String(task.bookTitle || '').toLowerCase().includes(searchQuery.toLowerCase());
        return matchesStatus && matchesCategory && matchesDate && matchesSearch;
      })
      .sort((a, b) => productionTaskRecencyMs(b) - productionTaskRecencyMs(a));
  }, [categoryFilter, customDate, dateFilter, searchQuery, statusFilter, tasks]);

  React.useEffect(() => {
    setListPage(1);
  }, [statusFilter, categoryFilter, dateFilter, customDate, searchQuery]);

  const listTotalPages = Math.max(1, Math.ceil(filteredTasks.length / LIST_PAGE_SIZE));
  const listSafePage = Math.min(listPage, listTotalPages);
  const pagedTasks = filteredTasks.slice((listSafePage - 1) * LIST_PAGE_SIZE, listSafePage * LIST_PAGE_SIZE);

	  React.useEffect(() => {
	    if (listPage !== listSafePage) setListPage(listSafePage);
	  }, [listPage, listSafePage]);

  React.useEffect(() => {
    const existingIds = new Set(tasks.map((task) => task.id));
    setSelectedIds((prev) => prev.filter((id) => existingIds.has(id)));
  }, [tasks]);

  const toggleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    const pageIds = pagedTasks.map((task) => task.id);
    const pageIdSet = new Set(pageIds);
    if (e.target.checked) {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
      return;
    }
    setSelectedIds((prev) => prev.filter((id) => !pageIdSet.has(id)));
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const fetchVideoBlob = React.useCallback(async (task: ProductionTask) => {
    if (task.status !== 'Completed' || !task.videoUrl) {
      throw new Error('当前任务还没有可下载的视频文件。');
    }
    const response = await fetch(task.videoUrl, { credentials: 'same-origin' });
    if (!response.ok) {
      throw new Error(`下载失败：${response.status}`);
    }
    return response.blob();
  }, []);

  const downloadViaAnchor = React.useCallback((task: ProductionTask) => {
    const link = document.createElement('a');
    link.href = task.videoUrl!;
    link.setAttribute('download', sanitizeVideoFilename(task.title));
    link.setAttribute('target', '_blank');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, []);

  const handleDownload = React.useCallback(async (task: ProductionTask) => {
    if (task.status !== 'Completed' || !task.videoUrl) return;
    setDownloadingIds((prev) => (prev.includes(task.id) ? prev : [...prev, task.id]));
    try {
      if (typeof window.showSaveFilePicker === 'function') {
        const blob = await fetchVideoBlob(task);
        const handle = await window.showSaveFilePicker({
          suggestedName: sanitizeVideoFilename(task.title),
          types: [
            {
              description: 'MP4 视频',
              accept: {
                'video/mp4': ['.mp4'],
              },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return;
      }
      downloadViaAnchor(task);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '');
      if (message.includes('AbortError')) {
        return;
      }
      setError(`下载视频失败：${message || '未知错误'}`);
    } finally {
      setDownloadingIds((prev) => prev.filter((id) => id !== task.id));
    }
  }, [downloadViaAnchor, fetchVideoBlob]);

	  const handleBatchDownload = React.useCallback(async () => {
    const selectedTasks = selectedIds
      .map((id) => tasks.find((item) => item.id === id))
      .filter((task): task is ProductionTask => Boolean(task && task.status === 'Completed' && task.videoUrl));
    if (selectedTasks.length === 0) return;

    const nextIds = selectedTasks.map((task) => task.id);
    setDownloadingIds((prev) => Array.from(new Set([...prev, ...nextIds])));

    try {
      if (selectedTasks.length > 1 && typeof window.showDirectoryPicker === 'function') {
        const directory = await window.showDirectoryPicker();
        for (const task of selectedTasks) {
          const blob = await fetchVideoBlob(task);
          const fileHandle = await directory.getFileHandle(sanitizeVideoFilename(task.title), { create: true });
          const writable = await fileHandle.createWritable();
          await writable.write(blob);
          await writable.close();
        }
        return;
      }

      for (const task of selectedTasks) {
        await handleDownload(task);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err || '');
      if (message.includes('AbortError')) {
        return;
      }
      setError(`批量下载失败：${message || '未知错误'}`);
    } finally {
      setDownloadingIds((prev) => prev.filter((id) => !nextIds.includes(id)));
    }
	  }, [fetchVideoBlob, handleDownload, selectedIds, tasks]);

  const deleteTasks = React.useCallback(async (ids: string[]) => {
    const uniqueIds = Array.from(new Set(ids)).filter(Boolean);
    if (uniqueIds.length === 0) return;
    setDeletingIds((prev) => Array.from(new Set([...prev, ...uniqueIds])));
    try {
      const result = await api.deleteVideoTasks(uniqueIds);
      setSelectedIds((prev) => prev.filter((id) => !result.deletedIds.includes(id)));
      const skippedText =
        result.skippedActive.length > 0
          ? `；${result.skippedActive.length} 条正在排队/渲染，已跳过`
          : '';
      const errorText = result.errors.length > 0 ? `；${result.errors.length} 条删除失败` : '';
      setNotice(result.deleted > 0 ? `已删除 ${result.deleted} 条视频记录${skippedText}${errorText}` : `未删除任何视频${skippedText}${errorText}`);
      setError(result.errors.length > 0 ? result.errors.map((item) => item.error).join('；') : null);
      await loadTasks({ showLoading: false });
    } catch (err) {
      setError(`删除视频失败：${err instanceof Error ? err.message : '未知错误'}`);
      setNotice(null);
    } finally {
      setDeletingIds((prev) => prev.filter((id) => !uniqueIds.includes(id)));
    }
  }, [loadTasks]);

  const handleDeleteTask = React.useCallback((task: ProductionTask) => {
    if (task.status === 'Pending' || task.status === 'Rendering') {
      setError('正在排队或渲染中的任务暂不能删除，请等待任务结束后再删除。');
      setNotice(null);
      return;
    }
    if (!window.confirm(`确定删除「${task.title}」吗？已完成成片会同时从输出目录删除。`)) return;
    void deleteTasks([task.id]);
  }, [deleteTasks]);

  const handleBatchDelete = React.useCallback(() => {
    const selectedTasks = selectedIds
      .map((id) => tasks.find((task) => task.id === id))
      .filter((task): task is ProductionTask => Boolean(task));
    if (selectedTasks.length === 0) return;
    const activeCount = selectedTasks.filter((task) => task.status === 'Pending' || task.status === 'Rendering').length;
    const deletableCount = selectedTasks.length - activeCount;
    if (deletableCount === 0) {
      setError('已选任务都还在排队或渲染中，暂不能删除。');
      setNotice(null);
      return;
    }
    const message =
      activeCount > 0
        ? `确定删除已选中的 ${deletableCount} 条已结束视频记录吗？另外 ${activeCount} 条正在排队/渲染会自动跳过。`
        : `确定删除已选中的 ${deletableCount} 条视频记录吗？已完成成片会同时从输出目录删除。`;
    if (!window.confirm(message)) return;
    void deleteTasks(selectedTasks.map((task) => task.id));
  }, [deleteTasks, selectedIds, tasks]);

  const taskPlatformLabel = (task: ProductionTask) => {
    if (task.platform) return task.platform;
    const text = `${task.title || ''} ${task.bookTitle || ''}`;
    if (/七猫/i.test(text)) return '七猫';
    if (/番茄/i.test(text)) return '番茄';
    return '本地';
  };

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <div className="space-y-3 py-2">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-2 bg-white p-1 rounded-lg border border-slate-200">
            {(['All', 'Pending', 'Rendering', 'Completed', 'Failed'] as const).map((status) => (
              <button
                key={status}
                onClick={() => setStatusFilter(status)}
                className={`px-4 py-1.5 rounded-md text-xs font-bold transition-all ${
                  statusFilter === status ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-500 hover:bg-slate-50'
                }`}
              >
                {status === 'All'
                  ? '全部任务'
                  : status === 'Pending'
                    ? '排队中'
                    : status === 'Rendering'
                      ? '渲染中'
                      : status === 'Completed'
                        ? '已完成'
                        : '制作失败'}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5">
              <CalendarDays size={14} className="text-slate-400" />
              <span className="text-[11px] font-bold text-slate-500">日期</span>
              <select
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value as DateFilter)}
                className="bg-transparent text-xs font-bold text-slate-700 outline-none"
              >
                <option value="All">全部日期</option>
                <option value="Today">今天</option>
                <option value="Yesterday">昨天</option>
                <option value="Last7">近 7 天</option>
                <option value="Custom">指定日期</option>
              </select>
            </label>
            {dateFilter === 'Custom' && (
              <input
                type="date"
                value={customDate}
                onChange={(e) => setCustomDate(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 outline-none"
              />
            )}
            <label className="relative flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5">
              <span className="text-[11px] font-bold text-slate-500">分类</span>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="min-w-[120px] appearance-none bg-transparent pr-5 text-xs font-bold text-slate-700 outline-none"
              >
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat === '全部' ? '全部分类' : cat}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-slate-400" />
            </label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
              <input
                type="text"
                placeholder="搜索任务标题/ID/书名"
                className="w-56 rounded-lg border border-slate-200 bg-white py-1.5 pl-9 pr-4 text-xs outline-none"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
	            <button
	              onClick={() => void handleBatchDownload()}
	              disabled={selectedIds.length === 0}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold flex items-center gap-2 transition-all ${
                selectedIds.length > 0 ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-slate-100 text-slate-400'
              }`}
            >
	              <Download size={14} />
	              批量下载
	            </button>
	            <button
	              onClick={handleBatchDelete}
	              disabled={selectedIds.length === 0}
	              className={`px-4 py-1.5 rounded-lg text-xs font-bold flex items-center gap-2 transition-all ${
	                selectedIds.length > 0 ? 'bg-rose-600 text-white hover:bg-rose-700' : 'bg-slate-100 text-slate-400'
	              }`}
	            >
	              <Trash2 size={14} />
	              批量删除
	            </button>
            <button
              type="button"
              onClick={() => void loadTasks({ showLoading: true })}
              className="px-4 py-1.5 bg-white text-slate-600 border border-slate-200 rounded-lg text-xs font-bold flex items-center gap-2 hover:bg-slate-50"
            >
              <RefreshCcw size={14} />
              刷新数据
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-400">
          <span>当前显示 {filteredTasks.length} / {tasks.length} 条视频任务</span>
          {dateFilter !== 'All' && <span className="text-blue-600">日期筛选已启用</span>}
          {categoryFilter !== '全部' && <span className="text-blue-600">分类：{categoryFilter}</span>}
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-700 text-xs font-bold">
          {error}
        </div>
      )}

      {notice && !error && (
        <div className="px-4 py-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 text-xs font-bold">
          {notice}
        </div>
      )}

      {!error && !isLoading && tasks.length === 0 && (
        <div className="px-4 py-6 rounded-lg border border-slate-200 bg-white text-slate-500 text-sm font-medium">
          本地接口已连接，但当前还没有视频任务或成片记录。
        </div>
      )}

      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden shadow-[0_2px_12px_-4px_rgba(0,0,0,0.05)]">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="text-[11px] text-slate-500 font-bold bg-[#f8f9fb] border-b border-slate-200/60 uppercase">
                <th className="px-5 py-3.5 tracking-wider w-10">
                  <input
                    type="checkbox"
                    checked={pagedTasks.length > 0 && pagedTasks.every((task) => selectedIds.includes(task.id))}
                    onChange={toggleSelectAll}
                  />
                </th>
                <th className="px-5 py-3.5 tracking-wider">任务标题 / ID</th>
                <th className="px-5 py-3.5 tracking-wider">属性/分类</th>
                <th className="px-5 py-3.5 tracking-wider">执行状态</th>
                <th className="px-5 py-3.5 tracking-wider">进度估算</th>
                <th className="px-5 py-3.5 tracking-wider">制作耗时</th>
                <th className="px-5 py-3.5 tracking-wider">更新时间</th>
                <th className="px-5 py-3.5 tracking-wider text-center">操作面板</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100/80">
              {pagedTasks.map((task) => (
                <tr key={task.id} className={selectedIds.includes(task.id) ? 'bg-blue-50/30' : 'hover:bg-slate-50/50'}>
                  <td className="px-5 py-4">
                    <input type="checkbox" checked={selectedIds.includes(task.id)} onChange={() => toggleSelect(task.id)} />
                  </td>
                  <td className="px-5 py-4">
                    <div>
                      <div className="font-bold text-slate-700 line-clamp-1 text-sm">{task.title}</div>
                      {task.parentTaskId && (
                        <div className="text-[9px] font-bold text-slate-400 mt-0.5">多章批量 · 本行为该书中一章的成片任务</div>
                      )}
                      <div className="text-[10px] text-slate-300 font-mono tracking-tighter mt-0.5">UID: {task.id}</div>
                    </div>
                  </td>
                  <td className="px-5 py-4">
                    <div className="flex flex-col gap-1">
                      <span className="px-2 py-0.5 bg-blue-50 text-blue-600 border border-blue-100 rounded text-[10px] font-bold w-fit">
                        {task.category || '未分类'}
                      </span>
                      <span className="text-[10px] text-slate-400 font-medium ml-1">
                        {taskPlatformLabel(task)} / {task.bookTitle || '本地任务'}
                      </span>
                    </div>
                  </td>
                  <td className="px-5 py-4 align-top">
                    <div className="space-y-1.5">
                      <span
                        className={`inline-flex items-center px-2.5 py-1 rounded text-[11px] font-bold ${
                          task.status === 'Completed'
                            ? 'bg-green-500 text-white'
                            : task.status === 'Rendering'
                              ? 'bg-blue-600 text-white'
                              : task.status === 'Pending'
                                ? 'bg-amber-50 text-amber-700 border border-amber-100'
                                : 'bg-rose-50 text-rose-600 border border-rose-100'
                        }`}
                      >
                        {task.status === 'Completed'
                          ? '制作成功'
                          : task.status === 'Rendering'
                            ? '正在生成'
                            : task.status === 'Pending'
                              ? '等待队列'
                              : '转换异常'}
                      </span>
                      {task.failureCode && (
                        <div className="text-[10px] text-rose-600 font-medium max-w-[200px] break-words">
                          {task.failureCode}
                        </div>
                      )}
                      {task.logs && task.logs.length > 0 && (
                        <div>
                          <button
                            type="button"
                            onClick={() => setExpandedLogId((id) => (id === task.id ? null : task.id))}
                            className="text-[10px] font-bold text-blue-600 hover:underline"
                          >
                            {expandedLogId === task.id ? '收起日志' : '查看日志'}
                          </button>
                          {expandedLogId === task.id && (
                            <pre className="mt-1 max-h-40 overflow-auto text-[9px] leading-snug bg-slate-900 text-slate-100 p-2 rounded whitespace-pre-wrap break-words max-w-[min(420px,80vw)]">
                              {task.logs.join('')}
                            </pre>
                          )}
                        </div>
                      )}
                    </div>
                  </td>
                  <td className="px-5 py-4">
                    <div className="w-32">
                      <div className="flex items-center justify-between mb-1 text-[10px] font-bold text-slate-400">
                        <span>{task.progress}%</span>
                      </div>
                      <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            task.status === 'Completed'
                              ? 'bg-green-500'
                              : task.status === 'Failed'
                                ? 'bg-rose-400'
                                : 'bg-blue-500'
                          }`}
                          style={{ width: `${task.progress}%` }}
                        />
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-4 text-[11px] font-bold text-slate-600">
                    {formatTaskElapsed(task)}
                  </td>
                  <td className="px-5 py-4 text-[11px] text-slate-500">
                    {task.completedAt || task.createdAt}
                  </td>
	                  <td className="px-5 py-4 text-center">
	                    <div className="inline-flex items-center justify-center gap-2">
	                      <button
	                        onClick={() => setPreviewTask(task)}
	                        disabled={task.status !== 'Completed' || !task.videoUrl}
	                        className={`px-3 py-1 rounded text-[10px] font-bold inline-flex items-center gap-1 ${
	                          task.status === 'Completed' && task.videoUrl
	                            ? 'bg-blue-50 text-blue-600 border border-blue-100 hover:bg-blue-100'
	                            : 'bg-slate-100 text-slate-400'
	                        }`}
	                      >
	                        <PlayCircle size={12} />
	                        预览
	                      </button>
	                      <button
	                        onClick={() => void handleDownload(task)}
	                        disabled={task.status !== 'Completed' || !task.videoUrl || downloadingIds.includes(task.id)}
	                        className={`px-3 py-1 rounded text-[10px] font-bold ${
	                          task.status === 'Completed' && task.videoUrl && !downloadingIds.includes(task.id)
	                            ? 'bg-slate-900 text-white hover:bg-slate-800'
	                            : 'bg-slate-100 text-slate-400'
	                        }`}
	                      >
	                        {downloadingIds.includes(task.id) ? '下载中...' : '下载'}
	                      </button>
	                      <button
	                        onClick={() => handleDeleteTask(task)}
	                        disabled={deletingIds.includes(task.id) || task.status === 'Pending' || task.status === 'Rendering'}
	                        className={`px-3 py-1 rounded text-[10px] font-bold ${
	                          !deletingIds.includes(task.id) && task.status !== 'Pending' && task.status !== 'Rendering'
	                            ? 'bg-rose-50 text-rose-600 border border-rose-100 hover:bg-rose-100'
	                            : 'bg-slate-100 text-slate-400'
	                        }`}
	                      >
	                        {deletingIds.includes(task.id) ? '删除中...' : '删除'}
	                      </button>
	                    </div>
	                  </td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={8} className="px-5 py-12 text-center text-sm font-medium text-slate-400">
                    正在读取本地任务数据...
                  </td>
                </tr>
              )}
              {!isLoading && filteredTasks.length === 0 && tasks.length > 0 && (
                <tr>
                  <td colSpan={8} className="px-5 py-12 text-center text-sm font-medium text-slate-400">
                    当前筛选条件下没有匹配任务
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <ListPaginationFooter
          page={listPage}
          totalItems={filteredTasks.length}
          pageSize={LIST_PAGE_SIZE}
          onPageChange={setListPage}
        />
      </div>

      {previewTask && previewTask.videoUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 px-4 py-6">
          <div className="w-full max-w-3xl rounded-lg bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-black text-slate-800">{previewTask.title}</div>
                <div className="text-[11px] font-bold text-slate-400">制作耗时：{formatTaskElapsed(previewTask)}</div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewTask(null)}
                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X size={18} />
              </button>
            </div>
            <div className="bg-slate-950">
              <video
                src={previewTask.videoUrl}
                controls
                autoPlay
                className="mx-auto max-h-[72vh] w-full bg-black"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
