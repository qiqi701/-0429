import path from 'path';
import { fileURLToPath } from 'url';
import { END_FRAME_LIBRARY_LABEL, TOP_LAYER_LIBRARY_LABEL } from '../shared/materialLibrary';

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(serverDir, '..');
const batchRoot = path.resolve(projectRoot, '..');

export const PORT = Number(process.env.PORT || 8787);

export const paths = {
  projectRoot,
  batchRoot,
  /** AI 切章：OpenAI 兼容，供本地 Node 子进程调用 */
  aiNovelChapterScript: path.join(batchRoot, 'ai_novel_chapter', 'novel_chapter.py'),
  templateDir: path.join(batchRoot, '模板制作'),
  tomatoSystemDir: path.join(batchRoot, '番茄小说下载', '生产系统'),
  qimaoRootDir: path.join(batchRoot, '七猫小说下载'),
  qimaoScriptsDir: path.join(batchRoot, '七猫小说下载', '七猫下载skill', 'scripts'),
  qimaoOutputDir: path.join(batchRoot, '七猫小说下载', 'output'),
  materialRoot: path.join(batchRoot, '模板制作', '素材库'),
  outputDir: path.join(batchRoot, '模板制作', '输出'),
  localStateDir: path.join(projectRoot, '.local-state'),
  uploadTempDir: path.join(projectRoot, '.local-state', 'upload-tmp'),
} as const;

export const tomatoCacheFile = path.join(
  paths.tomatoSystemDir,
  'cache',
  'monitor',
  'all_books_cache.json',
);

export const localNovelDir = path.join(paths.materialRoot, '小说库');
export const localNovelRewriteDir = path.join(localNovelDir, '.ai_rewrites');
export const processedDir = path.join(paths.materialRoot, '已处理');
export const backgroundLibraryDir = path.join(paths.materialRoot, '背景图片');
export const bgmLibraryDir = path.join(paths.materialRoot, '背景音乐');
export const topLayerLibraryDir = path.join(paths.materialRoot, TOP_LAYER_LIBRARY_LABEL);
export const endFrameLibraryDir = path.join(paths.materialRoot, END_FRAME_LIBRARY_LABEL);

export const aiTemplateStoreFile = 'ai-templates.json';
export const batchVideoTemplateStoreFile = 'batch-video-templates.json';
export const userAccountStoreFile = 'user-accounts.json';
export const authSessionStoreFile = 'auth-sessions.json';
export const distributionRecordStoreFile = 'distribution-records.json';
export const materialIndexStoreFile = 'material-index.json';
export const novelIndexStoreFile = 'novel-index.json';
export const outputVideoIndexStoreFile = 'output-video-index.json';
export const runtimeTaskSnapshotFile = 'runtime-tasks.snapshot.json';
export const runtimeTaskEventLogFile = 'runtime-task-events.jsonl';

export const qimaoRootDir = paths.qimaoRootDir;
export const qimaoOutputDir = paths.qimaoOutputDir;
export const tomatoSystemDir = paths.tomatoSystemDir;
export const qimaoScriptsDir = paths.qimaoScriptsDir;
export const templateDir = paths.templateDir;
export const materialRoot = paths.materialRoot;
export const outputDir = paths.outputDir;
