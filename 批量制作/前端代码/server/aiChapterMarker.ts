import fs from 'fs';
import { writeJsonFileAtomicSync } from './lib/fsutil';

/** 与入库 .txt 同名的轻量标记，仅表示该书已生成过 AI 切章 sidecar。 */
export const AI_CHAPTER_MARKER_SUFFIX = '.ai_chapter.v1.json';

export function aiChapterMarkerPathForNovelTxt(txtPath: string): string {
  return txtPath + AI_CHAPTER_MARKER_SUFFIX;
}

export type AiChapterMarkerV1 = {
  version: 1;
  appliedAt: string;
  storageMode?: 'sidecar_only';
};

export function readAiChapterMarker(txtPath: string): AiChapterMarkerV1 | null {
  try {
    const p = aiChapterMarkerPathForNovelTxt(txtPath);
    if (!fs.existsSync(p)) return null;
    const o = JSON.parse(fs.readFileSync(p, 'utf-8')) as Partial<AiChapterMarkerV1>;
    if (o && o.version === 1 && typeof o.appliedAt === 'string') {
      return {
        version: 1,
        appliedAt: o.appliedAt,
        storageMode: o.storageMode === 'sidecar_only' ? 'sidecar_only' : undefined,
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function writeAiChapterMarker(txtPath: string): void {
  const payload: AiChapterMarkerV1 = {
    version: 1,
    appliedAt: new Date().toISOString(),
    storageMode: 'sidecar_only',
  };
  writeJsonFileAtomicSync(aiChapterMarkerPathForNovelTxt(txtPath), payload);
}
