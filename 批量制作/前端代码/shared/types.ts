/**
 * Shared domain types used by both frontend and server.
 */

export type BookSource = 'Fanqie' | 'QiMao' | 'JiuZhou' | 'Local';

export interface Book {
  id: string;
  sourceId: string;
  seq?: string;
  iapId?: string;
  source: BookSource;
  title: string;
  author: string;
  coverUrl: string;
  description: string;
  tags: string[];
  wordCount?: number;
  chapterCount: number;
  status: 'Published' | 'Ongoing' | '完结' | '连载';
  channel?: '女频' | '男频' | '中性';
  primaryCategory?: string;
  currentStatus?: '已入库' | '已预处理' | '已生成视频';
  addedAt?: string;
  importedAt?: string;
  onShelfTime?: string;
  lastUpdated: string;
  /** 曾用系统内「AI 切章」生成过 sidecar 时，小说库/监控为 true（入库时的规则切章不算） */
  aiChapterPreprocessed?: boolean;
  /** ISO 时间，来自小说库同路径 .ai_chapter.v1.json */
  aiChapterAppliedAt?: string;
  /** 当前存在 AI 改写版正文时填充 */
  aiRewriteAppliedAt?: string;
  aiRewriteTemplateName?: string;
}

export interface Chapter {
  id: string;
  bookId: string;
  title: string;
  content: string;
  order: number;
}

export type TaskStatus = 'Pending' | 'Rendering' | 'Completed' | 'Failed';
export type TaskKind = 'scan' | 'import' | 'render' | 'composite' | 'script';

export interface ProductionTask {
  id: string;
  title: string;
  bookTitle: string;
  chapterTitle: string;
  platform?: string;
  status: TaskStatus;
  progress: number;
  createdAt: string;
  completedAt?: string;
  category?: string;
  failureCode?: string;
  videoUrl?: string;
  logs?: string[];
  kind?: TaskKind;
  parentTaskId?: string;
  childTaskIds?: string[];
  startedAt?: string;
  elapsedMs?: number;
  creatorAccountId?: string;
  creatorUsername?: string;
  creatorNickname?: string;
}

export interface Material {
  id: string;
  type: 'Background' | 'BGM' | 'EndFrame' | 'TopLayer';
  name: string;
  /** 本地 API 在索引中会带上绝对路径，供前端用磁盘文件名校正展示名 */
  file?: string;
  url: string;
  thumbnail?: string;
  category: string;
  useCount: number;
  status: 'Pending' | 'Approved' | 'Rejected';
  addedBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface VideoTemplate {
  id: string;
  name: string;
  config: {
    font: string;
    fontSize: number;
    lineSpacing: number;
    scrollSpeed: number;
    backgroundId?: string;
    bgmId?: string;
    endFrameId?: string;
  };
}

export interface BatchVideoTemplateConfig {
  fontSizePx: number;
  lineSpacingPx: number;
  paragraphLineHeight: number;
  paragraphGapEm: number;
  letterSpacingMode: 'default' | 'loose';
  indentMode: 'none' | 'firstLine';
  headerHeight: number;
  footerHeight: number;
  scrollStart: number;
  contentWidth: number;
  scrollSpeed: number;
}

export interface BatchVideoTemplate {
  id: string;
  name: string;
  config: BatchVideoTemplateConfig;
  createdAt: string;
  updatedAt: string;
}

export interface AIPromptTemplate {
  id: string;
  name: string;
  type: 'Rewrite' | 'Summary';
  prompt: string;
  weight: number;
  isActive: boolean;
  remark?: string;
  createdAt: string;
}

export interface DistributionRecord {
  id: string;
  videoNames: string[];
  pushCount: number;
  successCount: number;
  failureCount: number;
  createdAt: string;
  updatedAt: string;
}

export type AccountType = 'Primary' | 'SubAccount';
export type AccountStatus = 'Active' | 'Disabled';
export type RoleCode = 'super_admin' | 'operations_manager' | 'editor' | 'reviewer' | 'viewer';

export interface UserAccount {
  id: string;
  username: string;
  nickname: string;
  roleGroup: string;
  roleCode?: RoleCode;
  accountType?: AccountType;
  parentAccountId?: string | null;
  avatarUrl?: string;
  teamLeader: string;
  email: string;
  mobile?: string;
  lastLogin: string;
  createdAt: string;
  isActive: boolean;
  status?: AccountStatus;
}

export interface AuthUser {
  id: string;
  username: string;
  nickname: string;
  roleGroup: string;
  roleCode: RoleCode;
  accountType: AccountType;
  parentAccountId: string | null;
  email: string;
  mobile?: string;
  lastLogin: string;
  createdAt: string;
  isActive: boolean;
  status: AccountStatus;
}

export interface AuthLoginResult {
  user: AuthUser;
}

export interface TomatoNovel {
  id: string;
  sourceBookId?: string;
  seq?: string;
  source?: 'Fanqie' | 'QiMao' | 'Local';
  name: string;
  author: string;
  wordCount: number;
  chapterCount: number;
  genre: number;
  creationStatus: number;
  permissionStatus: number;
  onShelfTime: string;
  latestUpdateTime: string;
  categoryText: string;
  distributors: string[];
  firstSeen?: string;
  dateKeyUsed?: string;
  downloadStatus: 'None' | 'Pending' | 'Downloaded' | 'Failed';
  currentStatus?: '已入库' | '已预处理' | '已生成视频';
  downloadProgress?: number;
  file?: string;
  /** 对应小说库 txt 存在 AI 切章 sidecar 标记时由接口填充（监控列表「已存小说库」时用于展示小标签） */
  aiChapterPreprocessed?: boolean;
  aiChapterAppliedAt?: string;
  aiRewriteAppliedAt?: string;
  aiRewriteTemplateName?: string;
}
