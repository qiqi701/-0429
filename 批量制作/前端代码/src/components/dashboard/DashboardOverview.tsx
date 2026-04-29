import React from 'react';
import { 
  TrendingUp,
  Video,
  BookOpen,
  Image as ImageIcon,
  Activity,
  Eye,
  RefreshCcw,
  ServerCrash,
} from 'lucide-react';
import { Material, ProductionTask, TomatoNovel } from '../../types';
import { api } from '../../services/api';
import { productionTaskRecencyMs, sortByLatestTimeDesc } from '../../utils/listTimeSort';

function numberText(value: number) {
  return new Intl.NumberFormat('zh-CN').format(value);
}

function taskStatusLabel(task: ProductionTask) {
  if (task.status === 'Completed') return '流程结束';
  if (task.status === 'Rendering') return `渲染执行中 (${task.progress}%)`;
  if (task.status === 'Pending') return '等待队列';
  return '链路中断';
}

export default function DashboardOverview({
  onOpenTasks,
  onOpenBooks,
  onOpenMaterials,
}: {
  onOpenTasks?: () => void;
  onOpenBooks?: () => void;
  onOpenMaterials?: () => void;
}) {
  const [tasks, setTasks] = React.useState<ProductionTask[]>([]);
  const [books, setBooks] = React.useState<TomatoNovel[]>([]);
  const [materials, setMaterials] = React.useState<Material[]>([]);
  const [isHealthy, setIsHealthy] = React.useState(true);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadDashboard = React.useCallback(async (opts?: { showLoading?: boolean; includeHealth?: boolean }) => {
    const showLoading = opts?.showLoading !== false;
    const includeHealth = opts?.includeHealth !== false;
    if (showLoading) setIsLoading(true);
    try {
      const [taskData, bookData, materialData] = await Promise.all([
        api.getVideoTasks(),
        api.getNovelLibraryBooks(),
        api.getMaterials(),
      ]);
      setTasks(taskData);
      setBooks(bookData);
      setMaterials(materialData);
      if (includeHealth) {
        const health = await api.health();
        setIsHealthy(health.ok);
      }
      setError(null);
    } catch (err) {
      setTasks([]);
      setBooks([]);
      setMaterials([]);
      setIsHealthy(false);
      setError(err instanceof Error ? err.message : '无法连接本地 API');
    } finally {
      if (showLoading) setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadDashboard({ showLoading: true, includeHealth: true });
  }, [loadDashboard]);

  React.useEffect(() => {
    const hasActiveTasks = tasks.some((task) => task.status === 'Pending' || task.status === 'Rendering');
    if (!hasActiveTasks) return;
    const timer = window.setInterval(() => void loadDashboard({ showLoading: false, includeHealth: false }), 3000);
    return () => window.clearInterval(timer);
  }, [loadDashboard, tasks]);

  const completedTasks = React.useMemo(
    () => tasks.filter((task) => task.status === 'Completed'),
    [tasks],
  );
  const activeTasks = React.useMemo(
    () => tasks.filter((task) => task.status === 'Pending' || task.status === 'Rendering'),
    [tasks],
  );
  const failedTasks = React.useMemo(
    () => tasks.filter((task) => task.status === 'Failed'),
    [tasks],
  );
  const backgroundMaterials = React.useMemo(
    () => materials.filter((material) => material.type === 'Background'),
    [materials],
  );
  const recentTasks = React.useMemo(() => {
    const pool = activeTasks.length > 0 ? activeTasks : tasks;
    return sortByLatestTimeDesc(pool, productionTaskRecencyMs).slice(0, 5);
  }, [activeTasks, tasks]);

  const stats = [
    {
      label: '本地成片总数',
      value: numberText(completedTasks.length),
      change: `${activeTasks.length} 个进行中`,
      icon: Video,
      trendClass: 'bg-emerald-50 text-emerald-600',
    },
    {
      label: '可制作小说',
      value: numberText(books.length),
      change: `${books.filter((book) => book.source === 'Local').length} 本手动导入`,
      icon: BookOpen,
      trendClass: 'bg-blue-50 text-blue-600',
    },
    {
      label: '本地素材总数',
      value: numberText(materials.length),
      change: `${backgroundMaterials.length} 张背景图`,
      icon: ImageIcon,
      trendClass: 'bg-indigo-50 text-indigo-600',
    },
    {
      label: '失败任务',
      value: numberText(failedTasks.length),
      change: isHealthy ? 'API 已连接' : 'API 异常',
      icon: isHealthy ? Activity : ServerCrash,
      trendClass: isHealthy ? 'bg-amber-50 text-amber-600' : 'bg-rose-50 text-rose-600',
    },
  ];

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {error && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-700">
          仪表盘数据读取失败：{error}
        </div>
      )}

      {/* Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat, idx) => (
          <div key={idx} className="bg-white p-5 rounded-lg border border-slate-200 shadow-[0_2px_12px_-4px_rgba(0,0,0,0.05)] flex flex-col justify-between group hover:border-blue-200 transition-all">
            <div className="flex items-center justify-between mb-2">
               <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">{stat.label}</p>
               <div className={`p-1.5 rounded bg-slate-50 text-slate-400 group-hover:text-blue-500 transition-all`}>
                  <stat.icon size={14} />
               </div>
            </div>
            <div className="flex items-end justify-between">
              <p className="text-2xl font-black text-slate-800 tracking-tight">{stat.value}</p>
              <span className={`text-[10px] font-black px-1.5 py-0.5 rounded ${stat.trendClass}`}>
                {stat.change}
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Task List Preview */}
        <div className="lg:col-span-2 space-y-4">
          <div className="bg-white rounded-lg border border-slate-200 shadow-[0_2px_12px_-4px_rgba(0,0,0,0.05)] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-white">
               <div className="flex items-center gap-2">
                  <div className="w-1.5 h-4 bg-blue-600 rounded-full"></div>
                  <h3 className="font-bold text-slate-800 text-sm">正在运行的任务监控</h3>
               </div>
               <button onClick={onOpenTasks} className="text-[11px] font-bold text-blue-600 hover:underline">查看所有记录</button>
            </div>
            
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="text-[11px] text-slate-400 font-bold bg-[#f8f9fb] border-b border-slate-200/60 uppercase">
                    <th className="px-5 py-3 tracking-wider">名称/标识符</th>
                    <th className="px-5 py-3 tracking-wider">当前环节</th>
                    <th className="px-5 py-3 tracking-wider">执行效率</th>
                    <th className="px-5 py-3 tracking-wider text-right">响应时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100/80">
                  {recentTasks.map((task) => (
                    <tr key={task.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-5 py-4">
                        <div className="font-bold text-slate-700 text-xs line-clamp-1">{task.title}</div>
                        <div className="text-[9px] text-slate-300 font-mono tracking-tighter mt-0.5">UID: {task.id}</div>
                      </td>
                      <td className="px-5 py-4">
                         <div className="flex items-center gap-2">
                            <span className={`h-1.5 w-1.5 rounded-full ${
                              task.status === 'Completed' ? 'bg-emerald-500' :
                              task.status === 'Rendering' ? 'bg-blue-500 animate-pulse' :
                              task.status === 'Pending' ? 'bg-amber-500' : 'bg-rose-500'
                            }`}></span>
                            <span className={`text-[11px] font-bold ${
                              task.status === 'Completed' ? 'text-emerald-600' :
                              task.status === 'Rendering' ? 'text-blue-600' :
                              task.status === 'Pending' ? 'text-amber-600' : 'text-rose-600'
                            }`}>
                              {taskStatusLabel(task)}
                            </span>
                         </div>
                      </td>
                      <td className="px-5 py-4">
                        <div className="h-1 w-24 bg-slate-100 rounded-full overflow-hidden">
                           <div 
                             className={`h-full ${
                               task.status === 'Completed' ? 'bg-emerald-400' :
                               task.status === 'Failed' ? 'bg-rose-400' :
                               task.status === 'Pending' ? 'bg-amber-400' : 'bg-blue-400'
                             }`} 
                             style={{ width: `${task.progress}%` }}
                           ></div>
                        </div>
                      </td>
                      <td className="px-5 py-4 text-right">
                        <span className="text-[10px] text-slate-400 font-bold font-mono">
                          {(task.completedAt || task.createdAt).split(' ')[1] || '-'}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {!isLoading && recentTasks.length === 0 && (
                    <tr>
                      <td colSpan={4} className="px-5 py-10 text-center text-sm font-medium text-slate-400">
                        当前没有任务记录
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Sidebar Cards */}
        <div className="space-y-4">
          <div className="bg-white rounded-lg border border-slate-200 shadow-[0_2px_12px_-4px_rgba(0,0,0,0.05)]">
             <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between">
                <span className="text-[11px] font-black text-slate-400 uppercase tracking-widest">快捷访问工具</span>
                <button onClick={() => void loadDashboard({ showLoading: true })} className="p-1 hover:bg-slate-50 rounded text-slate-300">
                   <RefreshCcw size={12} />
                </button>
             </div>
             <div className="p-2 space-y-1">
                {[
                  { label: '视频任务列表', sub: `${activeTasks.length} 个进行中`, color: 'bg-blue-500', onClick: onOpenTasks },
                  { label: '小说库', sub: `${books.length} 本可制作小说`, color: 'bg-emerald-500', onClick: onOpenBooks },
                  { label: '素材库', sub: `${materials.length} 项本地素材`, color: 'bg-amber-500', onClick: onOpenMaterials },
                ].map((item, idx) => (
                  <button key={idx} onClick={item.onClick} className="w-full p-2.5 flex items-center justify-between rounded-md hover:bg-slate-50 transition-all group">
                     <div className="flex items-center gap-3">
                        <div className={`w-1 h-3 rounded-full ${item.color}`}></div>
                        <div className="text-left">
                           <p className="text-xs font-bold text-slate-700">{item.label}</p>
                           <p className="text-[10px] text-slate-400">{item.sub}</p>
                        </div>
                     </div>
                     <Eye size={14} className="text-slate-200 group-hover:text-blue-500 transition-all" />
                  </button>
                ))}
             </div>
          </div>
        </div>
      </div>
    </div>
  );
}
