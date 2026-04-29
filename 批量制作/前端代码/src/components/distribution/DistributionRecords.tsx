import React from 'react';
import { 
  RefreshCw, 
  Grid, 
  ChevronUp, 
  ChevronDown, 
  FileText,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';
import { MOCK_DISTRIBUTION_RECORDS } from '../../services/mockData';
import { DistributionRecord } from '../../types';
import { parseListTimeMs, sortByLatestTimeDesc } from '../../utils/listTimeSort';
import { api } from '../../services/api';

export default function DistributionRecords() {
  const [records, setRecords] = React.useState<DistributionRecord[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadRecords = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await api.getDistributionRecords();
      setRecords(sortByLatestTimeDesc(data, (r) =>
        Math.max(parseListTimeMs(r.updatedAt), parseListTimeMs(r.createdAt)),
      ));
      setError(null);
    } catch (err) {
      setRecords(sortByLatestTimeDesc(MOCK_DISTRIBUTION_RECORDS, (r) =>
        Math.max(parseListTimeMs(r.updatedAt), parseListTimeMs(r.createdAt)),
      ));
      setError(err instanceof Error ? err.message : '分发记录读取失败');
    } finally {
      setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  return (
    <div className="flex flex-col gap-4 animate-in fade-in duration-300">
      {/* Search/Toolbar Area */}
      <div className="flex items-center justify-between py-2">
        <button
          onClick={() => void loadRecords()}
          className="p-2 bg-[#2d3a4b] text-white rounded hover:bg-slate-700 transition-all shadow-sm"
        >
          <RefreshCw size={18} />
        </button>
        <button className="p-2 bg-white border border-slate-200 text-slate-600 rounded hover:bg-slate-50 transition-all shadow-sm">
          <Grid size={18} />
        </button>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 shadow-sm overflow-hidden">
        {error && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-700">
            分发记录接口异常：{error}
          </div>
        )}
        <div className="overflow-x-auto min-h-[500px]">
          <table className="w-full text-left border-collapse table-fixed">
            <thead>
              <tr className="bg-[#f8fafc] border-b border-slate-200 divide-x divide-slate-100">
                <th className="p-4 w-48 text-xs font-bold text-slate-700 text-center uppercase tracking-wider">
                  <div className="flex items-center justify-center gap-1 cursor-pointer group">
                    ID <SortIcon />
                  </div>
                </th>
                <th className="p-4 w-64 text-xs font-bold text-slate-700 text-center uppercase tracking-wider">视频名称</th>
                <th className="p-4 w-32 text-xs font-bold text-slate-700 text-center uppercase tracking-wider">推送数量</th>
                <th className="p-4 w-32 text-xs font-bold text-slate-700 text-center uppercase tracking-wider">成功数量</th>
                <th className="p-4 w-32 text-xs font-bold text-slate-700 text-center uppercase tracking-wider">失败数量</th>
                <th className="p-4 w-48 text-xs font-bold text-slate-700 text-center uppercase tracking-wider">
                  <div className="flex items-center justify-center gap-1 cursor-pointer group">
                    创建时间 <SortIcon />
                  </div>
                </th>
                <th className="p-4 w-48 text-xs font-bold text-slate-700 text-center uppercase tracking-wider">
                  <div className="flex items-center justify-center gap-1 cursor-pointer group">
                    修改时间 <SortIcon />
                  </div>
                </th>
                <th className="p-4 w-24 text-xs font-bold text-slate-700 text-center uppercase tracking-wider">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.map((record) => (
                <tr key={record.id} className="hover:bg-slate-50/50 transition-colors divide-x divide-slate-100">
                  <td className="p-4 text-xs text-slate-500 font-mono tracking-tight text-center">
                    {record.id}
                  </td>
                  <td className="p-4">
                    <div className="flex flex-col gap-1.5 justify-center items-center">
                      {record.videoNames.map((name, idx) => (
                        <span 
                          key={`${record.id}-${idx}`}
                          className="px-2.5 py-1 rounded bg-[#eff6ff] text-[#3b82f6] text-[10px] font-medium border border-blue-100/50 truncate w-full text-center"
                        >
                          {name}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="p-4 text-center">
                    <span className="inline-flex items-center justify-center w-10 py-1 rounded bg-[#eff6ff] text-[#3b82f6] text-[11px] font-bold border border-blue-100/50">
                      {record.pushCount}
                    </span>
                  </td>
                  <td className="p-4 text-center">
                    <span className="inline-flex items-center justify-center w-10 py-1 rounded bg-[#eff6ff] text-[#3b82f6] text-[11px] font-bold border border-blue-100/50">
                      {record.successCount}
                    </span>
                  </td>
                  <td className="p-4 text-center">
                    <span className="inline-flex items-center justify-center w-10 py-1 rounded bg-[#eff6ff] text-[#3b82f6] text-[11px] font-bold border border-blue-100/50">
                      {record.failureCount}
                    </span>
                  </td>
                  <td className="p-4 text-center text-xs text-slate-500 font-mono">
                    {record.createdAt}
                  </td>
                  <td className="p-4 text-center text-xs text-slate-500 font-mono">
                    {record.updatedAt}
                  </td>
                  <td className="p-4 text-center">
                    <button className="p-2 text-white bg-[#3b82f6] rounded hover:bg-blue-600 transition-all shadow-sm shadow-blue-500/20 active:scale-95">
                      <FileText size={16} />
                    </button>
                  </td>
                </tr>
              ))}
              {isLoading && (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-sm text-slate-400">
                    正在读取分发记录...
                  </td>
                </tr>
              )}
              {!isLoading && records.length === 0 && (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-sm text-slate-400">
                    当前还没有分发记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination placeholder */}
        <div className="p-4 border-t border-slate-200 bg-white flex items-center justify-between">
          <div className="flex items-center gap-6">
            <div className="relative">
              <select className="appearance-none pl-3 pr-8 py-1.5 bg-white border border-slate-200 rounded text-xs outline-none cursor-pointer focus:border-blue-400">
                <option>10条/页</option>
                <option>20条/页</option>
              </select>
              <div className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                <ChevronDown size={14} />
              </div>
            </div>
            <span className="text-xs text-slate-500">共 {records.length} 条</span>
          </div>
          <div className="flex items-center gap-2">
            <button className="p-1.5 border border-slate-200 rounded text-slate-300 hover:bg-slate-50 transition-all disabled:opacity-30" disabled>
              <ChevronLeft size={16} />
            </button>
            <button className="w-8 h-8 bg-blue-500 text-white rounded text-xs font-bold">1</button>
            <button className="p-1.5 border border-slate-200 rounded text-slate-300 hover:bg-slate-50 transition-all disabled:opacity-30" disabled>
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function SortIcon() {
  return (
    <div className="flex flex-col text-slate-300 group-hover:text-slate-500 transition-colors">
      <ChevronUp size={8} className="-mb-0.5" />
      <ChevronDown size={8} />
    </div>
  );
}
