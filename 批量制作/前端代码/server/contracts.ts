import type { TaskKind } from '../shared/types';

export interface QimaoScanRequest {
  date?: string;
  channel?: 'female' | 'male' | 'all';
  minWordCount?: number;
  maxWordCount?: number;
  pageSize?: number;
  chapters?: number;
}

export interface VideoTaskRequestLayout {
  textTop: number;
  textBottom: number;
  firstLineY?: number;
  rollingWidth: number;
  speed: number;
  fontSize: number;
  lineSpacing: number;
  delaySec?: number;
}

export interface CreateVideoTaskRequest {
  bookName?: string;
  bookId?: string;
  platform?: string;
  chapterTitle?: string;
  chapterNos?: number[];
  backgroundId?: string | null;
  topLayerId?: string | null;
  endFrameId?: string | null;
  bgmId?: string | null;
  layout?: VideoTaskRequestLayout;
  maxRenderTasks?: number;
}

export interface CreateBatchVideoTasksRequest {
  books: Array<{ bookName: string; bookId: string; platform: string }>;
  backgroundId?: string | null;
  topLayerId?: string | null;
  endFrameId?: string | null;
  bgmId?: string | null;
  layout?: VideoTaskRequestLayout;
}

export interface TaskEventRecord {
  taskId: string;
  at: string;
  type: 'created' | 'updated' | 'completed' | 'failed' | 'log';
  kind?: TaskKind;
  status?: string;
  message?: string;
}
