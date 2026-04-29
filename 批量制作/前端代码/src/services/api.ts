import {
  AIPromptTemplate,
  AuthLoginResult,
  AuthUser,
  BatchVideoTemplate,
  DistributionRecord,
  Material,
  ProductionTask,
  TomatoNovel,
  UserAccount,
} from '../types';
import { normalizeMaterialCategory } from '../utils/materialDisplayName';

export type VideoTaskEnqueueResult = { total: number; tasks: ProductionTask[] };
export type AiChapterTaskEnqueueResult = VideoTaskEnqueueResult & { deduped?: boolean; script?: string };
export type AiRewriteTaskEnqueueResult = VideoTaskEnqueueResult & { deduped?: number; missingBooks?: string[] };

/** 兼容 BFF 返回 `{ total, tasks }`、误返回任务数组、或缺少 `tasks` 字段等情况 */
export function normalizeVideoTaskEnqueueResult(raw: unknown): { total: number; tasks: ProductionTask[] } {
  if (Array.isArray(raw)) {
    return { total: raw.length, tasks: raw as ProductionTask[] };
  }
  if (raw && typeof raw === 'object') {
    const o = raw as { total?: number; tasks?: unknown };
    const tasks = Array.isArray(o.tasks) ? (o.tasks as ProductionTask[]) : [];
    const total = typeof o.total === 'number' ? o.total : tasks.length;
    return { total, tasks };
  }
  return { total: 0, tasks: [] };
}

export interface HealthStatus {
  ok: boolean;
  commands: Array<{ name: string; ok: boolean; detail: string }>;
  paths: Array<{ name: string; path: string; ok: boolean }>;
  configs?: Array<{
    name: string;
    file: string;
    ok: boolean;
    fileExists: boolean;
    keys: Array<{ key: string; ok: boolean; source: string }>;
  }>;
  checkedAt?: number;
  cached?: boolean;
}

export interface AppBuildMeta {
  buildId: string;
  assets: string[];
}

export interface VideoTaskNosResult {
  bookName: string;
  bookId: string;
  taskNos: number[];
}

export interface AiChapterValidationErrorItem {
  code: string;
  message: string;
  meta?: Record<string, unknown>;
}

export type ApiRequestError = Error & {
  apiErrorCode?: string;
  apiValidationErrors?: AiChapterValidationErrorItem[];
};

function formatAiChapterValidationItem(item: AiChapterValidationErrorItem): string {
  const code = String(item.code || '').trim();
  const message = String(item.message || '').trim();
  if (code && message) {
    return `${message}（${code}）`;
  }
  return message || code || '未知校验失败';
}

export function formatAiChapterSplitRequestError(error: unknown): string {
  const err = error as ApiRequestError | undefined;
  if (err?.apiErrorCode === 'validation_failed' && Array.isArray(err.apiValidationErrors) && err.apiValidationErrors.length > 0) {
    return `AI 切章未通过校验：${err.apiValidationErrors.map(formatAiChapterValidationItem).join('；')}`;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return 'AI 切章失败。请检查：本机已安装 python3、批量制作/ai_novel_chapter/.env 已配 Key、且 npm 跑在能访问该脚本的工程目录下。';
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
    ...options,
  });

  if (!response.ok) {
    const text = await response.text();
    let apiError: string | null = null;
    let parsed: {
      error?: string;
      errorCode?: string;
      validationErrors?: AiChapterValidationErrorItem[];
    } | null = null;
    try {
      parsed = JSON.parse(text) as {
        error?: string;
        errorCode?: string;
        validationErrors?: AiChapterValidationErrorItem[];
      };
    } catch {
      /* 响应体不是 JSON */
    }
    if (typeof parsed?.error === 'string' && parsed.error.trim()) {
      apiError = parsed.error.trim();
    }
    const raw = (apiError ?? text.trim()) || `Request failed: ${response.status}`;
    const err = new Error(raw) as ApiRequestError;
    if (typeof parsed?.errorCode === 'string' && parsed.errorCode.trim()) {
      err.apiErrorCode = parsed.errorCode.trim();
    }
    if (Array.isArray(parsed?.validationErrors)) {
      err.apiValidationErrors = parsed.validationErrors.filter(
        (item) => item && typeof item.code === 'string' && typeof item.message === 'string',
      );
    }
    if (
      response.status === 404 &&
      (raw.includes('Cannot POST') || raw.includes('无法 POST'))
    ) {
      err.message =
        '本地 API 未提供该接口（Cannot POST）。请在「批量制作/前端代码」目录执行 npm run api 并完全重启 API 进程后再试；不要用未重载的旧终端里挂起的 node/tsx。';
    }
    if (response.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('auth:unauthorized'));
    }
    throw err;
  }

  return response.json() as Promise<T>;
}

/** multipart 上传，不得设置 JSON Content-Type */
async function sendFormData<T>(url: string, body: FormData, method: 'POST' | 'PATCH' = 'POST'): Promise<T> {
  const response = await fetch(url, { method, body, credentials: 'same-origin' });

  if (!response.ok) {
    const text = await response.text();
    let apiError: string | null = null;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (typeof parsed?.error === 'string' && parsed.error.trim()) {
        apiError = parsed.error.trim();
      }
    } catch {
      /* 非 JSON */
    }
    if (response.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('auth:unauthorized'));
    }
    throw new Error((apiError ?? text.trim()) || `Request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export const api = {
  login(payload: { username: string; password: string }) {
    return request<AuthLoginResult>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getCurrentUser() {
    return request<AuthLoginResult>('/api/auth/me');
  },

  logout() {
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  updateCurrentProfile(payload: { nickname?: string; currentPassword?: string; newPassword?: string }) {
    return request<AuthLoginResult>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  health(options?: { force?: boolean }) {
    const suffix = options?.force ? '?force=1' : '';
    return request<HealthStatus>(`/api/health${suffix}`);
  },

  getAppBuild() {
    return request<AppBuildMeta>('/api/app-build');
  },

  scanTomato() {
    return request<ProductionTask>('/api/tomato/scan', { method: 'POST' });
  },

  scanQimao(params: {
    date?: string;
    channel?: 'female' | 'male' | 'all';
    minWordCount?: number;
    maxWordCount?: number;
    pageSize?: number;
    chapters?: number;
  } = {}) {
    return request<ProductionTask>('/api/qimao/scan', {
      method: 'POST',
      body: JSON.stringify(params),
    });
  },

  getNovelMonitorBooks(params: { date?: string; minWordCount?: number; maxWordCount?: number; source?: 'All' | 'Fanqie' | 'QiMao' } = {}) {
    const search = new URLSearchParams();
    if (params.date) search.set('date', params.date);
    if (params.minWordCount) search.set('minWordCount', String(params.minWordCount));
    if (params.maxWordCount) search.set('maxWordCount', String(params.maxWordCount));
    if (params.source && params.source !== 'All') search.set('source', params.source);
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<TomatoNovel[]>(`/api/novels/monitor${suffix}`);
  },

  getNovelLibraryBooks(params: { date?: string; minWordCount?: number; maxWordCount?: number; source?: 'All' | 'Fanqie' | 'QiMao' | 'Local' } = {}) {
    const search = new URLSearchParams();
    if (params.date) search.set('date', params.date);
    if (params.minWordCount) search.set('minWordCount', String(params.minWordCount));
    if (params.maxWordCount) search.set('maxWordCount', String(params.maxWordCount));
    if (params.source && params.source !== 'All') search.set('source', params.source);
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<TomatoNovel[]>(`/api/novels/library${suffix}`);
  },

  deleteNovelFromLibrary(id: string, title?: string) {
    const search = new URLSearchParams();
    if (title) search.set('title', title);
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<{ ok: boolean; deleted: boolean; deletedFiles: string[] }>(
      `/api/novels/library/${encodeURIComponent(id)}${suffix}`,
      { method: 'DELETE' },
    );
  },

  /** 番茄+七猫「监控池」：默认今日（与 GET /api/novels/monitor 一致） */
  getTomatoMonitorBooks(
    params: { date?: string; minWordCount?: number; maxWordCount?: number; source?: 'All' | 'Fanqie' | 'QiMao' } = {},
  ) {
    const search = new URLSearchParams();
    if (params.date) search.set('date', params.date);
    if (params.minWordCount) search.set('minWordCount', String(params.minWordCount));
    if (params.maxWordCount) search.set('maxWordCount', String(params.maxWordCount));
    if (params.source && params.source !== 'All') search.set('source', params.source);
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<TomatoNovel[]>(`/api/tomato/monitor-books${suffix}`);
  },

  /** 仅「本地小说库 .txt」列表；不含远程监控缓存。 */
  getTomatoLocalBooks(
    params: { date?: string; minWordCount?: number; maxWordCount?: number; source?: 'All' | 'Fanqie' | 'QiMao' | 'Local' } = {},
  ) {
    const search = new URLSearchParams();
    if (params.date) search.set('date', params.date);
    if (params.minWordCount) search.set('minWordCount', String(params.minWordCount));
    if (params.maxWordCount) search.set('maxWordCount', String(params.maxWordCount));
    if (params.source && params.source !== 'All') search.set('source', params.source);
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<TomatoNovel[]>(`/api/tomato/local-books${suffix}`);
  },

  importNovelsToLibrary(payload: {
    books: Array<{
      id?: string;
      bookId?: string;
      sourceBookId?: string;
      bookName?: string;
      name?: string;
      source: 'Fanqie' | 'QiMao';
      onShelfTime?: string;
      shelfDate?: string;
    }>;
  }) {
    return request<{ imported: number; files: string[]; tasks: ProductionTask[] }>('/api/novels/import-to-library', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  downloadTomato(payload: {
    mode?: 'top20' | 'today30';
    books?: Array<{ bookId: string; bookName?: string }>;
  } = {}) {
    return request<ProductionTask>('/api/tomato/download', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getMaterials() {
    return request<Material[]>('/api/materials').then((items) => items.map(normalizeMaterialCategory));
  },

  getStoryMaterialCategories() {
    return request<{ categories: string[] }>('/api/story-material-categories');
  },

  putStoryMaterialCategories(payload: { categories: string[] }) {
    return request<{ categories: string[] }>('/api/story-material-categories', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  /** 将文件写入 模板制作/素材库 下与当前 tab 对应的子目录。字段：type、可选 category、files */
  uploadMaterials(formData: FormData) {
    return sendFormData<{ ok: boolean; saved: number; files: string[] }>('/api/materials/upload', formData);
  },

  updateMaterial(id: string, formData: FormData) {
    return sendFormData<{ ok: boolean }>(`/api/materials/${encodeURIComponent(id)}`, formData, 'PATCH');
  },

  deleteMaterial(id: string) {
    return request<{ ok: boolean }>(`/api/materials/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  createVideoTask(payload: {
    bookName?: string;
    bookId?: string;
    platform?: string;
    contentSource?: 'original' | 'rewrite';
    rawContent?: string;
    chapterTitle?: string;
    chapterNos?: number[];
    /** 单书制作时入队成片子任务数：1=仅首图任务（适合单章/粘贴流），2=前两个任务（从小说库跳转默认） */
    maxRenderTasks?: number;
    backgroundId?: string | null;
    topLayerId?: string | null;
    endFrameId?: string | null;
    bgmId?: string | null;
    layout?: {
      textTop: number;
      textBottom: number;
      firstLineY?: number;
      rollingWidth: number;
      speed: number;
      fontSize: number;
      lineSpacing: number;
      delaySec?: number;
    };
  }) {
    return request<VideoTaskEnqueueResult>('/api/videos/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getVideoTaskNos(params: {
    bookName?: string;
    bookId?: string;
    platform?: string;
    contentSource?: 'original' | 'rewrite';
    layout?: {
      textTop: number;
      textBottom: number;
      firstLineY?: number;
      rollingWidth: number;
      speed: number;
      fontSize: number;
      lineSpacing: number;
      delaySec?: number;
    };
  }) {
    const search = new URLSearchParams();
    if (params.bookName) search.set('bookName', params.bookName);
    if (params.bookId) search.set('bookId', params.bookId);
    if (params.platform) search.set('platform', params.platform);
    if (params.contentSource) search.set('contentSource', params.contentSource);
    if (params.layout) search.set('layout', JSON.stringify(params.layout));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<VideoTaskNosResult>(`/api/videos/task-nos${suffix}`);
  },

  createVideoTasksBatch(payload: {
    books: Array<{ bookName: string; bookId: string; platform: string }>;
    contentSource?: 'original' | 'rewrite';
    maxRenderTasks?: number;
    backgroundId?: string | null;
    topLayerId?: string | null;
    endFrameId?: string | null;
    bgmId?: string | null;
    layout?: {
      textTop: number;
      textBottom: number;
      firstLineY?: number;
      rollingWidth: number;
      speed: number;
      fontSize: number;
      lineSpacing: number;
      delaySec?: number;
    };
  }) {
    return request<VideoTaskEnqueueResult>('/api/videos/tasks/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getBatchVideoTemplates() {
    return request<BatchVideoTemplate[]>('/api/batch-video-templates');
  },

  createBatchVideoTemplate(payload: Omit<BatchVideoTemplate, 'createdAt' | 'updatedAt'> & { createdAt?: string; updatedAt?: string }) {
    return request<BatchVideoTemplate>('/api/batch-video-templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getVideoTasks() {
    return request<ProductionTask[]>('/api/videos/tasks');
  },

  deleteVideoTasks(ids: string[]) {
    const search = new URLSearchParams();
    search.set('ids', ids.join(','));
    return request<{
      deleted: number;
      deletedIds: string[];
      deletedFiles: string[];
      deletedRuntimeTaskIds: string[];
      skippedActive: Array<{ id: string; title: string; status: ProductionTask['status'] }>;
      errors: Array<{ id: string; error: string }>;
    }>(`/api/videos/tasks?${search.toString()}`, {
      method: 'DELETE',
    });
  },

  getRuntimeTasks(params: { ids?: string[] } = {}) {
    const search = new URLSearchParams();
    if (params.ids && params.ids.length > 0) search.set('ids', params.ids.join(','));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<ProductionTask[]>(`/api/runtime/tasks${suffix}`);
  },

  getAiTemplates() {
    return request<AIPromptTemplate[]>('/api/ai-templates');
  },

  enqueueNovelAiRewrite(payload: {
    templateId: string;
    books: Array<{
      id?: string;
      bookId?: string;
      sourceBookId?: string;
      title?: string;
      bookName?: string;
      platform?: string;
    }>;
  }) {
    return request<AiRewriteTaskEnqueueResult>('/api/novels/ai-rewrite', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  createAiTemplate(payload: Omit<AIPromptTemplate, 'createdAt'> & { createdAt?: string }) {
    return request<AIPromptTemplate>('/api/ai-templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAiTemplate(id: string, payload: Partial<AIPromptTemplate>) {
    return request<AIPromptTemplate>(`/api/ai-templates/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteAiTemplates(ids: string[]) {
    const search = new URLSearchParams();
    search.set('ids', ids.join(','));
    return request<{ deleted: number }>(`/api/ai-templates?${search.toString()}`, {
      method: 'DELETE',
    });
  },

  getAccounts() {
    return request<AuthUser[]>('/api/accounts');
  },

  createAccount(payload: Omit<UserAccount, 'createdAt'> & { createdAt?: string; password?: string }) {
    return request<{ account: AuthUser; initialPassword: string }>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAccount(id: string, payload: Partial<UserAccount>) {
    return request<AuthUser>(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  getAccountPassword(id: string) {
    return request<{
      account: AuthUser;
      available: boolean;
      password: string | null;
      message?: string;
    }>(`/api/accounts/${encodeURIComponent(id)}/password`);
  },

  updateAccountPassword(id: string, password: string) {
    return request<{ account: AuthUser; password: string }>(`/api/accounts/${encodeURIComponent(id)}/password`, {
      method: 'PUT',
      body: JSON.stringify({ password }),
    });
  },

  resetAccountPassword(id: string) {
    return request<{ account: AuthUser; temporaryPassword: string }>(`/api/accounts/${encodeURIComponent(id)}/reset-password`, {
      method: 'POST',
    });
  },

  toggleAccountStatus(id: string) {
    return request<AuthUser>(`/api/accounts/${encodeURIComponent(id)}/toggle-status`, {
      method: 'POST',
    });
  },

  deleteAccounts(ids: string[]) {
    const search = new URLSearchParams();
    search.set('ids', ids.join(','));
    return request<{ deleted: number }>(`/api/accounts?${search.toString()}`, {
      method: 'DELETE',
    });
  },

  getDistributionRecords() {
    return request<DistributionRecord[]>('/api/distribution-records');
  },

  getNovelContent(bookId: string, options?: { contentSource?: 'original' | 'rewrite' }) {
    const search = new URLSearchParams();
    if (options?.contentSource) search.set('contentSource', options.contentSource);
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<{
      content: string;
      /** 由服务端对完整 txt 计算，不依赖被截断的 content */
      chapterNos?: number[];
      fullLength?: number;
      contentTruncated?: boolean;
      file: string;
      originalFile?: string;
      title?: string;
      sourceBookId?: string;
      source?: 'Fanqie' | 'QiMao' | 'JiuZhou' | 'Local';
      platform?: string;
      styleCategory?: string | null;
      categoryText?: string;
      contentSource?: 'original' | 'rewrite';
      rewriteInfo?: {
        templateId: string;
        templateName: string;
        createdAt: string;
        updatedAt: string;
      } | null;
      chapterPreprocess?: {
        sectionCount: number;
        chapterNos: number[];
        plainTextLength: number;
        sidecarFile: string;
        generatedAt: string;
        sectionSummaries: Array<{
          index: number;
          title: string;
          chapterNo: number | null;
          charCount: number;
        }>;
      } | null;
    }>(`/api/novels/${encodeURIComponent(bookId)}/content${suffix}`);
  },

  getNovelMeta(bookId: string) {
    return request<{
      title?: string;
      sourceBookId?: string;
      source?: 'Fanqie' | 'QiMao' | 'JiuZhou' | 'Local';
      platform?: string;
      styleCategory?: string | null;
      categoryText?: string;
      currentStatus?: string;
      downloadStatus?: string;
      author?: string;
      wordCount?: number;
      chapterCount?: number;
    }>(`/api/novels/${encodeURIComponent(bookId)}/meta`);
  },

  getNovelRewriteContent(bookId: string) {
    return request<{
      content: string;
      meta: {
        templateId: string;
        templateName: string;
        prompt: string;
        createdAt: string;
        updatedAt: string;
      };
    }>(`/api/novels/${encodeURIComponent(bookId)}/rewrite`);
  },

  saveNovelRewriteContent(bookId: string, content: string) {
    return request<{
      ok: boolean;
      meta: {
        templateId: string;
        templateName: string;
        prompt: string;
        createdAt: string;
        updatedAt: string;
      };
    }>(`/api/novels/${encodeURIComponent(bookId)}/rewrite`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    });
  },

  /** 完整章节侧车：每节含 title + body（与阅读页同一套 HTML→纯文本切分） */
  getNovelChaptersDetail(bookId: string, options?: { force?: boolean }) {
    const q = options?.force ? '?force=1' : '';
    return request<{
      version: 1;
      sourceFile: string;
      sourceMtimeMs: number;
      sourceSize: number;
      plainTextLength: number;
      sectionCount: number;
      chapterNos: number[];
      generatedAt: string;
      sections: Array<{
        index: number;
        title: string;
        chapterNo: number | null;
        body: string;
        charCount: number;
      }>;
    }>(`/api/novels/${encodeURIComponent(bookId)}/chapters${q}`);
  },

  /** 为小说库内所有 .txt 生成/更新 .chapters.v1.json */
  ensureLibraryChapterSidecars(body?: { force?: boolean; limit?: number }) {
    return request<{ ok: boolean; processed: number; failed: number; errors: string[] }>(
      '/api/novels/library/ensure-chapter-sidecars',
      { method: 'POST', body: JSON.stringify(body || {}) },
    );
  },

  /**
   * 本地 Python `ai_novel_chapter/novel_chapter.py` 大模型切章。
   * 当前为后台异步排队：返回 runtime task，完成后再由前端轮询结果与刷新章节。
   */
  postNovelAiChapterSplit(bookId: string) {
    return request<AiChapterTaskEnqueueResult>('/api/novels/ai-chapter-split', {
      method: 'POST',
      body: JSON.stringify({ bookId }),
    });
  },
};
