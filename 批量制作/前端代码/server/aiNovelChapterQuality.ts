import {
  novelBackendHtmlToDisplayPlain,
  preprocessNovelRawForStorage,
  stripLeadingFrontMatterFromPlain,
} from '../src/utils/novelChapters';

const WHOLE_BOOK_WRAPPER_RE = /^【?\s*第[一二三四五六七八九十百千万零两0-9０-９]+\s*章\s*整本\s*】?$/;

function recommendedMinSectionCount(plainTextLength: number): number {
  if (plainTextLength >= 60000) return 12;
  if (plainTextLength >= 40000) return 10;
  if (plainTextLength >= 25000) return 8;
  if (plainTextLength >= 16000) return 6;
  if (plainTextLength >= 10000) return 4;
  if (plainTextLength >= 5000) return 2;
  return 1;
}

function stripSyntheticWholeBookWrapper(plain: string): {
  text: string;
  stripped: boolean;
} {
  const normalized = String(plain || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return { text: '', stripped: false };
  }
  const lines = normalized.split('\n');
  const first = String(lines[0] || '').trim();
  if (!WHOLE_BOOK_WRAPPER_RE.test(first)) {
    return { text: normalized, stripped: false };
  }
  const rest = lines.slice(1).join('\n').trim();
  if (!rest) {
    return { text: normalized, stripped: false };
  }
  const analyzed = preprocessNovelRawForStorage(rest);
  const chapterLikeCount = analyzed.sections.filter(
    (section) =>
      section.chapterNo != null &&
      section.body.trim().length > 0,
  ).length;
  if (chapterLikeCount > 0) {
    return { text: normalized, stripped: false };
  }
  return { text: rest, stripped: true };
}

export type PreparedNovelTextForAiChapter = {
  rawLength: number;
  plainTextLength: number;
  strippedSyntheticWrapper: boolean;
  text: string;
};

export function prepareNovelTextForAiChapter(raw: string): PreparedNovelTextForAiChapter {
  const plain = novelBackendHtmlToDisplayPlain(String(raw || '').replace(/^\uFEFF/, ''));
  const stripped = stripSyntheticWholeBookWrapper(plain);
  const narrative = stripLeadingFrontMatterFromPlain(stripped.text);
  return {
    rawLength: String(raw || '').length,
    plainTextLength: narrative.length,
    strippedSyntheticWrapper: stripped.stripped,
    text: narrative,
  };
}

function buildComparableNarrative(text: string): string {
  const analyzed = preprocessNovelRawForStorage(text);
  const sections = analyzed.sections.filter(
    (section) => section.title !== '篇首 / 元信息' && section.body.trim().length > 0,
  );
  const joined = (sections.length > 0 ? sections.map((section) => section.body) : [text]).join('\n');
  return joined.replace(/\s+/g, '');
}

function assessNarrativeFidelity(sourceText: string, aiOutput: string): string[] {
  const issues: string[] = [];
  const sourceNarrative = buildComparableNarrative(sourceText);
  const outputNarrative = buildComparableNarrative(aiOutput);

  if (!sourceNarrative || !outputNarrative) {
    issues.push('切章前后正文为空，无法确认内容保真');
    return issues;
  }

  const ratio = outputNarrative.length / Math.max(1, sourceNarrative.length);
  if (ratio < 0.94 || ratio > 1.08) {
    issues.push(
      `切章后正文长度偏差过大（原文 ${sourceNarrative.length} / 输出 ${outputNarrative.length}，比例 ${ratio.toFixed(3)}）`,
    );
  }

  if (/<[a-z!/][^>]*>/i.test(aiOutput)) {
    issues.push('AI 输出中仍含明显 HTML / 标签痕迹，疑似污染正文');
  }

  const sampleCount = Math.min(16, Math.max(6, Math.floor(sourceNarrative.length / 1800) + 5));
  const chunkLength = sourceNarrative.length >= 12000 ? 120 : 80;
  let orderedHits = 0;
  let missed = 0;
  let lastFound = 0;

  for (let i = 0; i < sampleCount; i++) {
    const start = Math.min(
      Math.max(
        0,
        Math.floor((i * Math.max(1, sourceNarrative.length - chunkLength)) / Math.max(1, sampleCount - 1)),
      ),
      Math.max(0, sourceNarrative.length - chunkLength),
    );
    const chunk = sourceNarrative.slice(start, start + chunkLength);
    if (chunk.length < Math.min(32, chunkLength)) {
      continue;
    }
    const orderedIndex = outputNarrative.indexOf(chunk, lastFound);
    if (orderedIndex >= 0) {
      orderedHits += 1;
      lastFound = orderedIndex + chunk.length;
      continue;
    }
    if (outputNarrative.indexOf(chunk) < 0) {
      missed += 1;
    }
  }

  if (orderedHits < Math.ceil(sampleCount * 0.7)) {
    issues.push(`全文顺序保真不足（${orderedHits}/${sampleCount} 个抽样片段按顺序命中）`);
  }
  if (missed > Math.floor(sampleCount * 0.2)) {
    issues.push(`全文覆盖不足（${missed}/${sampleCount} 个抽样片段未在输出中命中）`);
  }

  return issues;
}

export type AiChapterQualityReport = {
  ok: boolean;
  plainTextLength: number;
  recommendedMinSectionCount: number;
  sectionCount: number;
  chapterNos: number[];
  maxSectionCharCount: number;
  fidelitySampleCount: number;
  issues: string[];
};

export function assessAiChapterOutputQuality(
  sourceText: string,
  aiOutput: string,
  plainTextLengthHint?: number,
): AiChapterQualityReport {
  const analyzed = preprocessNovelRawForStorage(aiOutput);
  const contentSections = analyzed.sections.filter(
    (section) =>
      section.title !== '篇首 / 元信息' &&
      section.body.trim().length > 0,
  );
  const chapterLikeSections = contentSections.filter((section) => section.chapterNo != null);
  const plainTextLength = Math.max(
    Number(plainTextLengthHint || 0),
    analyzed.plainTextLength,
  );
  const sectionCount = chapterLikeSections.length > 0 ? chapterLikeSections.length : contentSections.length;
  const maxSectionCharCount = contentSections.reduce(
    (max, section) => Math.max(max, section.charCount),
    0,
  );
  const recommended = recommendedMinSectionCount(plainTextLength);
  const issues: string[] = [];

  if (plainTextLength >= 5000 && sectionCount < recommended) {
    issues.push(`当前正文约 ${plainTextLength} 字，仅切出 ${sectionCount} 节，低于建议的至少 ${recommended} 节`);
  }

  if (plainTextLength >= 10000 && plainTextLength > 0) {
    const ratio = maxSectionCharCount / plainTextLength;
    if (ratio >= 0.82) {
      issues.push('最大单节占比过高，说明正文大概率仍未真正切开');
    }
  }

  if (plainTextLength >= 10000 && analyzed.chapterNos.length <= 1) {
    issues.push('可制作章号仍不足 2 个，无法支撑常规多章节生产');
  }

  if (maxSectionCharCount > 3000) {
    issues.push(`存在单节超过 3000 字，说明切章粒度仍偏粗（当前最大单节 ${maxSectionCharCount} 字）`);
  }

  issues.push(...assessNarrativeFidelity(sourceText, aiOutput));

  const sourceNarrative = buildComparableNarrative(sourceText);
  const fidelitySampleCount = Math.min(16, Math.max(6, Math.floor(sourceNarrative.length / 1800) + 5));

  return {
    ok: issues.length === 0,
    plainTextLength,
    recommendedMinSectionCount: recommended,
    sectionCount,
    chapterNos: analyzed.chapterNos,
    maxSectionCharCount,
    fidelitySampleCount,
    issues,
  };
}

export function buildAiChapterQualityErrorMessage(report: AiChapterQualityReport): string {
  const detail = report.issues.join('；');
  return `AI 切章结果未通过校验，已取消生成章节侧车：${detail}。`;
}
