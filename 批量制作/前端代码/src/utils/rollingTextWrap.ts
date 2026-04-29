/**
 * 成片 `batch_sop_v2.auto_fit_px` 的折行宽度（wrap_w）与制作页预览应对齐：
 * wrap_w = max(1, ROLLING_WIDTH - SHADOW_OFFSET[0] - ROLLING_WRAP_SAFETY_PX)
 *
 * Python 常量见：批量制作/模板制作/config.py（SHADOW_OFFSET、ROLLING_WRAP_SAFETY_PX）
 */

export const NOVEL_VIDEO_ROLLING_SHADOW_OFFSET_X_PX = 2;

/** 成片折行时在列宽与阴影之外再抠出少量像素防裁字；数值须与 Python `ROLLING_WRAP_SAFETY_PX` 一致 */
export const NOVEL_VIDEO_ROLLING_WRAP_SAFETY_PX = 14;

/** Python `auto_fit_px` 中与 `--rolling-width`（制作页「内容区域宽度」）配套的可用折行宽（像素） */
export function effectiveRollingWrapWidthPx(rollingWidthPx: number): number {
  const w = Math.floor(Number(rollingWidthPx));
  if (!Number.isFinite(w)) return 1;
  return Math.max(1, w - NOVEL_VIDEO_ROLLING_SHADOW_OFFSET_X_PX - NOVEL_VIDEO_ROLLING_WRAP_SAFETY_PX);
}
