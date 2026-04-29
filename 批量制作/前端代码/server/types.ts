import type { ProductionTask, TaskKind, TaskStatus } from '../shared/types';

export type RuntimeTaskStatus = TaskStatus;

export interface VideoLayoutPayload {
  textTop: number;
  textBottom: number;
  firstLineY?: number;
  rollingWidth: number;
  speed: number;
  fontSize: number;
  lineSpacing: number;
  delaySec?: number;
}

export interface RuntimeTask extends ProductionTask {
  output?: string;
  logs: string[];
}

export interface ScriptTaskOptions {
  title: string;
  cwd: string;
  command?: string;
  args: string[];
  kind?: TaskKind;
  bookTitle?: string;
  chapterTitle?: string;
  platform?: string;
  category?: string;
  novelSourceFile?: string;
  parentTaskId?: string;
  creatorAccountId?: string;
  creatorUsername?: string;
  creatorNickname?: string;
}

export interface LocalNovelMatch {
  seq: string;
  title: string;
  file: string;
  renderFile?: string;
  source: 'Fanqie' | 'QiMao' | 'Local';
  sourceId: string;
}

export interface VideoBookTaskOptions {
  title: string;
  matchedNovel: LocalNovelMatch;
  platform?: string;
  queueCategory: string;
  renderCategory: string;
  contentSource?: 'original' | 'rewrite';
  chapterTitle?: string;
  chapterNos?: number[];
  backgroundId?: string | null;
  topLayerId?: string | null;
  endFrameId?: string | null;
  /** 未传或 undefined：成片随机 BGM；有值则指定库内文件 */
  bgmId?: string | null;
  layout?: VideoLayoutPayload;
  creatorAccountId?: string;
  creatorUsername?: string;
  creatorNickname?: string;
  /**
   * 本页单书创建时限制入队的成片子任务数（对 list-tasks 结果截断前 N 个）。
   * 未传时处理全部，与「批量多书」一致。
   */
  maxRenderTasks?: number;
}

export interface AiChapterTaskOptions {
  title: string;
  sourceFile: string;
  sourceBookId: string;
  bookTitle: string;
}

export interface AiRewriteTaskOptions {
  title: string;
  originalFile: string;
  templateId: string;
  templateName: string;
  prompt: string;
  sourceBookId: string;
  bookTitle: string;
}
