import type { BatchVideoTemplateConfig } from '../types';

const CANVAS_HEIGHT = 1280;

export const DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG: BatchVideoTemplateConfig = {
  fontSizePx: 30,
  lineSpacingPx: 10,
  paragraphLineHeight: 1.2,
  paragraphGapEm: 0.5,
  letterSpacingMode: 'default',
  indentMode: 'none',
  headerHeight: 320,
  footerHeight: 52,
  scrollStart: 533,
  contentWidth: 320,
  scrollSpeed: 125,
};

function clampNumber(value: unknown, fallback: number, min: number, max: number) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function normalizeBatchVideoTemplateConfig(
  input?: Partial<BatchVideoTemplateConfig> | null,
): BatchVideoTemplateConfig {
  const raw = input || {};
  const next: BatchVideoTemplateConfig = {
    fontSizePx: clampNumber(raw.fontSizePx, DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.fontSizePx, 8, 80),
    lineSpacingPx: clampNumber(raw.lineSpacingPx, DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.lineSpacingPx, 0, 64),
    paragraphLineHeight:
      raw.paragraphLineHeight === 1 || raw.paragraphLineHeight === 1.2 || raw.paragraphLineHeight === 1.5
        ? raw.paragraphLineHeight
        : DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.paragraphLineHeight,
    paragraphGapEm:
      raw.paragraphGapEm === 0.5 || raw.paragraphGapEm === 1
        ? raw.paragraphGapEm
        : DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.paragraphGapEm,
    letterSpacingMode:
      raw.letterSpacingMode === 'loose' || raw.letterSpacingMode === 'default'
        ? raw.letterSpacingMode
        : DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.letterSpacingMode,
    indentMode:
      raw.indentMode === 'firstLine' || raw.indentMode === 'none'
        ? raw.indentMode
        : DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.indentMode,
    headerHeight: clampNumber(raw.headerHeight, DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.headerHeight, 0, CANVAS_HEIGHT),
    footerHeight: clampNumber(raw.footerHeight, DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.footerHeight, 32, CANVAS_HEIGHT),
    scrollStart: clampNumber(raw.scrollStart, DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.scrollStart, 0, CANVAS_HEIGHT),
    contentWidth: clampNumber(raw.contentWidth, DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.contentWidth, 100, 720),
    scrollSpeed: clampNumber(raw.scrollSpeed, DEFAULT_BATCH_VIDEO_TEMPLATE_CONFIG.scrollSpeed, 1, 500),
  };

  const minVisibleBand = 120;
  const minBlueGreenGap = 16;
  const minScroll = next.headerHeight + minBlueGreenGap;
  const maxScroll = Math.max(minScroll, CANVAS_HEIGHT - next.footerHeight - minVisibleBand);
  next.scrollStart = Math.min(maxScroll, Math.max(minScroll, next.scrollStart));
  const maxFooter = Math.max(32, CANVAS_HEIGHT - next.scrollStart - minVisibleBand);
  next.footerHeight = Math.min(maxFooter, Math.max(32, next.footerHeight));
  return next;
}

export function buildVideoLayoutFromTemplateConfig(config: BatchVideoTemplateConfig) {
  return {
    textTop: config.headerHeight,
    textBottom: CANVAS_HEIGHT - config.footerHeight,
    firstLineY: config.scrollStart,
    rollingWidth: config.contentWidth,
    speed: config.scrollSpeed,
    fontSize: config.fontSizePx,
    lineSpacing: config.lineSpacingPx,
  };
}
