export const TOP_LAYER_LIBRARY_LABEL = '顶层图库';
export const END_FRAME_LIBRARY_LABEL = '尾帧视频库';

export const MATERIAL_VIEW_LABELS = {
  materials: '素材中台',
  'materials-bg': '背景图库',
  'materials-music': '音频库',
  'materials-end': END_FRAME_LIBRARY_LABEL,
  'materials-top': TOP_LAYER_LIBRARY_LABEL,
} as const;

const LEGACY_LIBRARY_LABELS: Record<string, string> = {
  佛像: TOP_LAYER_LIBRARY_LABEL,
};

export function normalizeLegacyMaterialLibraryLabel(label: string): string {
  const value = String(label || '').trim();
  return LEGACY_LIBRARY_LABELS[value] || value;
}
