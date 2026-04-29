import React from 'react';

/**
 * 仅使用 div/span，避免在 <p> 内嵌块级元素（否则 React 报 validateDOMNesting / hydration 警告）
 */
export default function SidebarFooter({ isOpen }: { isOpen: boolean }) {
  if (!isOpen) {
    return (
      <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center font-bold text-xs mx-auto border-2 border-white shadow-sm">
        U
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 italic text-slate-800">
      <div className="w-10 h-10 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center border-2 border-white shadow-sm font-bold">
        U
      </div>
      <div className="flex-1 min-w-0 min-h-0">
        <div className="text-xs font-bold text-slate-800 truncate">管理员 liuguan</div>
        <div
          className="mt-0.5 text-[10px] font-bold text-green-500 flex flex-row items-center flex-nowrap gap-1"
          role="status"
        >
          <span
            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-green-500 animate-pulse"
            aria-hidden="true"
          />
          <span>在线工作</span>
        </div>
      </div>
    </div>
  );
}
