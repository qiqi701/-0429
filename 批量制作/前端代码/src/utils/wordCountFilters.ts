export const WORD_COUNT_FILTERS = [
  { id: 'All', label: '全部字数', min: 0, max: 0 },
  { id: 'Under10k', label: '1万字以下', min: 0, max: 9999 },
  { id: '10kTo13k', label: '1万-1.3万', min: 10000, max: 12999 },
  { id: '13kTo20k', label: '1.3万-2万', min: 13000, max: 19999 },
  { id: '20kTo30k', label: '2万-3万', min: 20000, max: 29999 },
  { id: 'Over30k', label: '3万字以上', min: 30000, max: 0 },
] as const;

export type WordCountFilterId = typeof WORD_COUNT_FILTERS[number]['id'];

export function parseWordCountInput(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric) || numeric < 0) return undefined;
  return Math.round(numeric);
}

export function getWordCountRule(
  preset: WordCountFilterId,
  customMin?: string,
  customMax?: string,
) {
  const presetRule = WORD_COUNT_FILTERS.find((item) => item.id === preset) || WORD_COUNT_FILTERS[0];
  const min = parseWordCountInput(customMin);
  const max = parseWordCountInput(customMax);
  return {
    min: min ?? presetRule.min,
    max: max ?? presetRule.max,
    hasCustomRange: min != null || max != null,
  };
}

export function matchesWordCount(
  wordCount: number | undefined,
  preset: WordCountFilterId,
  customMin?: string,
  customMax?: string,
) {
  const rule = getWordCountRule(preset, customMin, customMax);
  const value = Number(wordCount || 0);
  const matchesMin = !rule.min || value >= rule.min;
  const matchesMax = !rule.max || value <= rule.max;
  return matchesMin && matchesMax;
}
