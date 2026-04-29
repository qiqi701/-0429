import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/** 各列表统一的每页条数 */
export const LIST_PAGE_SIZE = 10;

function clampPage(page: number, totalPages: number) {
  if (totalPages < 1) return 1;
  return Math.min(Math.max(1, page), totalPages);
}

type ListPaginationFooterProps = {
  page: number;
  totalItems: number;
  /** 默认 LIST_PAGE_SIZE */
  pageSize?: number;
  onPageChange: (next: number) => void;
  className?: string;
};

/**
 * 列表底部翻页：`pageSize` 条/页，页码区可横向滑动（多页时）。
 */
export function ListPaginationFooter({
  page,
  totalItems,
  pageSize = LIST_PAGE_SIZE,
  onPageChange,
  className = '',
}: ListPaginationFooterProps) {
  const totalPages = totalItems <= 0 ? 1 : Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = clampPage(page, totalPages);
  const size = Math.max(1, pageSize);
  const rangeStart = totalItems === 0 ? 0 : (safePage - 1) * size + 1;
  const rangeEnd = Math.min(totalItems, safePage * size);

  const pageNums = React.useMemo(() => Array.from({ length: totalPages }, (_, i) => i + 1), [totalPages]);

  return (
    <div
      className={`flex flex-col gap-2 border-t border-slate-200 bg-slate-50/95 px-3 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 ${className}`}
    >
      <p className="shrink-0 text-[11px] font-semibold tabular-nums text-slate-500">
        {totalItems === 0 ? (
          '共 0 条'
        ) : (
          <>
            第 <span className="text-slate-700">{rangeStart}</span>–
            <span className="text-slate-700">{rangeEnd}</span> 条，共{' '}
            <span className="text-slate-700">{totalItems}</span> 条 · 每页 {size} 条
          </>
        )}
      </p>
      <div className="flex min-w-0 max-w-full flex-1 items-center justify-end gap-1">
        <button
          type="button"
          aria-label="上一页"
          disabled={safePage <= 1 || totalItems === 0}
          onClick={() => onPageChange(safePage - 1)}
          className="shrink-0 rounded border border-slate-200 bg-white p-1.5 text-slate-600 shadow-sm transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft size={16} />
        </button>
        <div className="min-h-[2rem] min-w-0 flex-1 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-300 scrollbar-track-transparent [-webkit-overflow-scrolling:touch]">
          <div className="flex w-max flex-nowrap items-center justify-center gap-1 px-0.5 pb-1">
            {pageNums.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => onPageChange(p)}
                disabled={totalItems === 0}
                className={`min-w-[1.875rem] shrink-0 rounded px-2 py-1 text-center text-[11px] font-bold transition-colors disabled:opacity-40 ${
                  p === safePage
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'border border-transparent bg-white text-slate-600 hover:border-slate-200 hover:bg-slate-50'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          aria-label="下一页"
          disabled={safePage >= totalPages || totalItems === 0}
          onClick={() => onPageChange(safePage + 1)}
          className="shrink-0 rounded border border-slate-200 bg-white p-1.5 text-slate-600 shadow-sm transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}
