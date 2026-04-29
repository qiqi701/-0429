import fs from 'fs';
import path from 'path';
import { paths } from './config';

const MAX_CHUNK_CHARS = 12000;
const MAX_RETRIES = 4;
const RETRY_BASE_MS = 3000;

export type AiRewriteResult =
  | { ok: true; text: string; chunkCount: number }
  | { ok: false; error: string };

type AiConfig = {
  apiKey: string;
  baseUrl: string;
  model: string;
};

function readDotenvMap(filepath: string) {
  const map = new Map<string, string>();
  if (!fs.existsSync(filepath)) return map;
  const text = fs.readFileSync(filepath, 'utf-8');
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    map.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  return map;
}

function resolveAiConfig(): AiConfig {
  const envFile = path.join(path.dirname(paths.aiNovelChapterScript), '.env');
  const dotenvMap = readDotenvMap(envFile);
  const apiKey =
    String(process.env.OPENAI_API_KEY || process.env.AI_NOVEL_API_KEY || dotenvMap.get('OPENAI_API_KEY') || dotenvMap.get('AI_NOVEL_API_KEY') || '').trim();
  const baseUrl =
    String(
      process.env.OPENAI_BASE_URL ||
        process.env.AI_NOVEL_BASE_URL ||
        process.env.DASHSCOPE_COMPAT_BASE ||
        dotenvMap.get('OPENAI_BASE_URL') ||
        dotenvMap.get('AI_NOVEL_BASE_URL') ||
        dotenvMap.get('DASHSCOPE_COMPAT_BASE') ||
        'https://coding.dashscope.aliyuncs.com/v1',
    ).trim();
  const model =
    String(process.env.OPENAI_MODEL || process.env.AI_NOVEL_MODEL || dotenvMap.get('OPENAI_MODEL') || dotenvMap.get('AI_NOVEL_MODEL') || 'qwen-turbo').trim();

  if (!apiKey) {
    throw new Error(`缺少 AI 改写配置：未在 ${envFile} 或当前环境中找到 OPENAI_API_KEY / AI_NOVEL_API_KEY`);
  }
  return { apiKey, baseUrl, model };
}

export function splitNovelHeaderAndBody(content: string) {
  const text = String(content || '').replace(/^\uFEFF/, '');
  const chapterLine =
    text.match(/^(【?(?:第[0-9零一二三四五六七八九十百千两〇]+章|序章|楔子|番外|终章|尾声)[^ \n\r\t】]*】?|\d{1,3})\s*$/m);
  if (chapterLine && typeof chapterLine.index === 'number' && chapterLine.index > 0) {
    return {
      header: text.slice(0, chapterLine.index).trimEnd(),
      body: text.slice(chapterLine.index).trimStart(),
    };
  }

  const earlyBlank = text.slice(0, 3000).match(/\n\s*\n/);
  if (earlyBlank && typeof earlyBlank.index === 'number') {
    const splitAt = earlyBlank.index + earlyBlank[0].length;
    return {
      header: text.slice(0, splitAt).trimEnd(),
      body: text.slice(splitAt).trimStart(),
    };
  }

  return { header: '', body: text.trim() };
}

function chunkTextByParagraphs(text: string, maxChars = MAX_CHUNK_CHARS) {
  if (text.length <= maxChars) return [text];
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';
  for (const paragraph of paragraphs) {
    const piece = current ? `${current}\n\n${paragraph}` : paragraph;
    if (piece.length <= maxChars) {
      current = piece;
      continue;
    }
    if (current) {
      chunks.push(current);
      current = '';
    }
    if (paragraph.length <= maxChars) {
      current = paragraph;
      continue;
    }
    for (let start = 0; start < paragraph.length; start += maxChars) {
      chunks.push(paragraph.slice(start, start + maxChars));
    }
  }
  if (current) chunks.push(current);
  return chunks.filter((item) => item.trim());
}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function callChatCompletion(config: AiConfig, messages: Array<{ role: 'system' | 'user'; content: string }>) {
  let lastError = 'AI 改写失败';
  const url = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          temperature: 0.2,
          max_tokens: 10000,
        }),
      });
      const text = await response.text();
      if (!response.ok) {
        lastError = text || `HTTP ${response.status}`;
        throw new Error(lastError);
      }
      const parsed = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };
      const content = String(parsed?.choices?.[0]?.message?.content || '').trim();
      if (!content) {
        lastError = parsed?.error?.message || '模型返回空内容';
        throw new Error(lastError);
      }
      return content.replace(/^```(?:text|markdown)?/i, '').replace(/```$/i, '').trim();
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (attempt < MAX_RETRIES - 1) {
        await sleep(RETRY_BASE_MS * (attempt + 1));
        continue;
      }
    }
  }
  throw new Error(lastError);
}

function buildRewriteMessages(input: {
  templateName: string;
  prompt: string;
  chunkText: string;
  chunkIndex: number;
  chunkCount: number;
}) {
  return [
    {
      role: 'system' as const,
      content:
        '你是小说文案改写助手。你只能输出最终改写后的正文片段，不要解释、不要总结、不要添加 Markdown 代码块、不要加额外标题。',
    },
    {
      role: 'user' as const,
      content: [
        `改写模板名称：${input.templateName}`,
        '改写模板要求：',
        input.prompt,
        '',
        `当前是正文第 ${input.chunkIndex + 1}/${input.chunkCount} 段。请严格按照模板要求改写这一段。`,
        '要求：',
        '1. 只输出改写后的正文片段。',
        '2. 不要补充说明、不要加“改写后”之类提示。',
        '3. 如果模板只要求改动部分内容，其余未要求部分请保留为完整、自然、连贯的正文。',
        '4. 不要删除整段内容，不要把正文改成提纲。',
        '',
        '小说正文片段：',
        input.chunkText,
      ].join('\n'),
    },
  ];
}

export async function runAiNovelRewrite(
  input: {
    templateName: string;
    prompt: string;
    bodyText: string;
  },
  options?: {
    onProgress?: (message: string) => void;
  },
): Promise<AiRewriteResult> {
  try {
    const config = resolveAiConfig();
    const normalizedBody = String(input.bodyText || '').replace(/^\uFEFF/, '').trim();
    if (!normalizedBody) {
      return { ok: false, error: '没有可改写的正文内容' };
    }
    const chunks = chunkTextByParagraphs(normalizedBody);
    const outputs: string[] = [];

    options?.onProgress?.(`📦 改写分段：${chunks.length}`);
    for (let index = 0; index < chunks.length; index += 1) {
      options?.onProgress?.(`🔍 正在改写第 ${index + 1}/${chunks.length} 段`);
      const content = await callChatCompletion(
        config,
        buildRewriteMessages({
          templateName: input.templateName,
          prompt: input.prompt,
          chunkText: chunks[index] || '',
          chunkIndex: index,
          chunkCount: chunks.length,
        }),
      );
      outputs.push(content);
      options?.onProgress?.(`✅ 第 ${index + 1}/${chunks.length} 段改写完成`);
    }

    return {
      ok: true,
      text: outputs.join('\n\n').trim(),
      chunkCount: chunks.length,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'AI 改写失败',
    };
  }
}
