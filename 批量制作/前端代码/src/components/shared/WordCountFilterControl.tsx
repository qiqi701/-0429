import React from 'react';
import { WORD_COUNT_FILTERS, type WordCountFilterId } from '../../utils/wordCountFilters';

export function WordCountFilterControl({
  value,
  onChange,
  customMin,
  customMax,
  onCustomMinChange,
  onCustomMaxChange,
  maxUnlimited = false,
  onMaxUnlimitedChange,
  hidePreset = false,
  showCustomRange = true,
  showConfirmButton = false,
  onConfirm,
  confirmLabel = '确认',
}: {
  value: WordCountFilterId;
  onChange: (value: WordCountFilterId) => void;
  customMin: string;
  customMax: string;
  onCustomMinChange: (value: string) => void;
  onCustomMaxChange: (value: string) => void;
  maxUnlimited?: boolean;
  onMaxUnlimitedChange?: (value: boolean) => void;
  hidePreset?: boolean;
  showCustomRange?: boolean;
  showConfirmButton?: boolean;
  onConfirm?: () => void;
  confirmLabel?: string;
}) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      {!hidePreset && (
        <select
          value={value}
          onChange={(e) => onChange(e.target.value as WordCountFilterId)}
          className="px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white min-w-[118px]"
        >
          {WORD_COUNT_FILTERS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      )}
      {showCustomRange && (
        <div className="flex items-center gap-1.5 min-w-0">
          <input
            type="number"
            min={0}
            inputMode="numeric"
            placeholder="最小字数"
            value={customMin}
            onChange={(e) => onCustomMinChange(e.target.value)}
            onKeyDown={(e) => {
              if (showConfirmButton && onConfirm && e.key === 'Enter') {
                onConfirm();
              }
            }}
            className="w-[90px] px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white"
          />
          <span className="text-[11px] font-bold text-slate-400">-</span>
          <input
            type="number"
            min={0}
            inputMode="numeric"
            placeholder="最大字数"
            value={customMax}
            onChange={(e) => onCustomMaxChange(e.target.value)}
            disabled={maxUnlimited}
            onKeyDown={(e) => {
              if (showConfirmButton && onConfirm && e.key === 'Enter') {
                onConfirm();
              }
            }}
            className="w-[90px] px-3 py-2 rounded-lg border border-slate-200 text-xs outline-none bg-white disabled:bg-slate-50 disabled:text-slate-400"
          />
          {onMaxUnlimitedChange && (
            <button
              type="button"
              onClick={() => onMaxUnlimitedChange(!maxUnlimited)}
              className={`px-2.5 py-2 rounded-lg border text-[11px] font-bold shrink-0 whitespace-nowrap ${
                maxUnlimited
                  ? 'border-blue-200 bg-blue-50 text-blue-600'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              不限
            </button>
          )}
        </div>
      )}
      {showCustomRange && showConfirmButton && onConfirm && (
        <button
          type="button"
          onClick={onConfirm}
          className="px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 shrink-0 whitespace-nowrap"
        >
          {confirmLabel}
        </button>
      )}
    </div>
  );
}
