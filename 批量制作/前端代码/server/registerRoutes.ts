import type { Application, NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { base64UrlDecode, safeRelative, fileExists } from './lib/fsutil';
import {
  templateDir,
  tomatoSystemDir,
  qimaoScriptsDir,
  qimaoRootDir,
  qimaoOutputDir,
  tomatoCacheFile,
  outputDir,
  materialRoot,
  localNovelDir,
  paths,
} from './config';
import { getCachedCommandHealth, getEnvConfigState } from './env';
import {
  listAiTemplatesStore,
  listBatchVideoTemplatesStore,
  listAuthSessionsStore,
  writeJsonStore,
  listUserAccountsStore,
  listDistributionRecordsStore,
  nextNumericId,
} from './stores';
import { aiTemplateStoreFile, authSessionStoreFile, batchVideoTemplateStoreFile, userAccountStoreFile, distributionRecordStoreFile } from './config';
import { nowText, localDateText } from './lib/time';
import { resolveWhitelistedAssetPath, listMaterials, parseOptionalMaterialId, parseVideoLayout } from './materials';
import {
  getMaterialUploadGuardState,
  materialDeleteHandler,
  materialUpdateHandler,
  materialUploadHandler,
  tryAcquireMaterialUploadSlot,
} from './materialUpload';
import { loadStoryCategories, replaceStoryCategories } from './storyMaterialCategories';
import { resolveNovelFileByClientId_param, invalidateNovelPathIndex } from './novelPathIndex';
import {
  listMonitorBooks,
  listLocalNovelBooks,
  findLocalNovelMatch,
  copyQimaoBookToLibrary,
	  nextNovelSeq,
	  normalizeSourceBookId,
	  normalizeTitle,
	  normalizePlatformLabel,
  platformLabelFromSource,
  findNovelContentFileLegacyScan,
  upsertManualNovelToLibrary,
} from './novels';
import { extractNovelCategory, firstMatch } from './parsing';
import { inferNovelStyleFromFile } from './styleCategory';
import { novelBookRecencyMs } from './lib/time';
import {
  ensureAllLibraryNovelSidecars,
  ensureNovelChaptersSidecar,
  sidecarPathForNovelTxt,
} from './novelChapterPreprocess';
import {
  startScriptTask,
  enqueueAiChapterTask,
  enqueueAiRewriteTask,
  enqueueVideoBookTask,
	  listVideoTasks,
	  deleteVideoTasks,
	  listRuntimeTasks,
  getHasActiveRuntimeWork,
  listBatchSopTaskNosAsync,
} from './taskRuntime';
import {
  loadPreferredNovelSource,
  aiRewriteMetaPathForNovelTxt,
  aiRewriteTextPathForNovelTxt,
  readAiRewriteMeta,
  writeAiRewriteForNovelTxt,
} from './aiRewriteStorage';
import { aiChapterMarkerPathForNovelTxt } from './aiChapterMarker';
import { describeAiNovelScript } from './aiNovelChapterRun';
import { registerSseStreamRoute } from './sseTaskHub';
import type { AIPromptTemplate, AuthLoginResult, AuthUser, BatchVideoTemplate, RoleCode, UserAccount } from '../shared/types';
import type { RuntimeTask } from './types';
import type { QimaoScanRequest } from './contracts';
import { normalizeBatchVideoTemplateConfig } from '../src/utils/batchVideoTemplates';
import { extractChapterNumbersForProduction } from '../src/utils/novelChapters';
import {
  AUTH_COOKIE_NAME,
  AUTH_SESSION_TTL_MS,
  createPasswordRecord,
  createSessionRecord,
  DEFAULT_PRIMARY_USERNAME,
  generateTemporaryPassword,
  hashSessionToken,
  parseCookieHeader,
  sanitizeAuthUser,
  type StoredAuthSession,
  type StoredUserAccount,
  verifyPassword,
} from './auth';

fs.mkdirSync(paths.uploadTempDir, { recursive: true });

const materialUploadMulter = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, paths.uploadTempDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname);
      const base = path.basename(file.originalname, ext).slice(0, 80);
      cb(null, `${Date.now()}_${Math.random().toString(16).slice(2, 8)}_${base || 'upload'}${ext}`);
    },
  }),
  limits: { fileSize: 200 * 1024 * 1024, files: 100 },
});

/** 制作页单书入队时限制成片子任务数；未传则入队全部（与批量一致） */
function parseMaxRenderTasks(body: unknown): number | undefined {
  const v = (body as { maxRenderTasks?: unknown })?.maxRenderTasks;
  if (v === undefined || v === null || v === '') return undefined;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n < 1) return undefined;
  return Math.min(n, 32);
}

function parseChapterNos(body: unknown): number[] | undefined {
  const raw = (body as { chapterNos?: unknown })?.chapterNos;
  if (!Array.isArray(raw)) return undefined;
  const nos = Array.from(
    new Set(
      raw
        .map((value) => Math.floor(Number(value)))
        .filter((value) => Number.isFinite(value) && value >= 1),
    ),
  ).sort((a, b) => a - b);
  return nos.length > 0 ? nos.slice(0, 32) : undefined;
}

function parseVideoContentSource(value: unknown, fallback: 'original' | 'rewrite' = 'original') {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'rewrite') return 'rewrite' as const;
  if (raw === 'original') return 'original' as const;
  return fallback;
}

type AuthedRequest = Request & { authAccount?: StoredUserAccount; authSession?: StoredAuthSession };
type AppPermission =
  | 'templates:manage'
  | 'materials:manage'
  | 'story-categories:manage'
  | 'scan:run'
  | 'novels:import'
  | 'novels:delete'
  | 'novels:process'
  | 'videos:enqueue';

function isPublicApiPath(reqPath: string) {
  return reqPath === '/health' || reqPath === '/auth/login';
}

function setAuthCookie(res: Response, token: string) {
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: AUTH_SESSION_TTL_MS,
  });
}

function clearAuthCookie(res: Response) {
  res.cookie(AUTH_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
}

function readSessionToken(req: Request) {
  const cookies = parseCookieHeader(req.headers.cookie);
  return String(cookies[AUTH_COOKIE_NAME] || '').trim();
}

function invalidateAccountSessions(accountId: string, keepSessionId?: string) {
  const sessions = listAuthSessionsStore();
  const nextSessions = sessions.filter(
    (item) => item.accountId !== accountId || (keepSessionId && item.id === keepSessionId),
  );
  if (nextSessions.length !== sessions.length) {
    writeJsonStore(authSessionStoreFile, nextSessions);
  }
}

function findAuthenticatedAccount(req: Request) {
  const token = readSessionToken(req);
  if (!token) return null;
  const sessions = listAuthSessionsStore();
  const session = sessions.find((item) => item.tokenHash === hashSessionToken(token));
  if (!session) return null;
  const accounts = listUserAccountsStore();
  const account = accounts.find((item) => item.id === session.accountId);
  if (!account || account.status !== 'Active' || account.isActive === false) return null;
  return { session, account, sessions, accounts };
}

function authMiddleware(req: Request, res: Response, next: NextFunction) {
  if (isPublicApiPath(req.path)) {
    next();
    return;
  }
  const found = findAuthenticatedAccount(req);
  if (!found) {
    clearAuthCookie(res);
    res.status(401).json({ error: '请先登录主账户或子账号。', errorCode: 'unauthorized' });
    return;
  }
  const { session, account, sessions } = found;
  const reqWithAuth = req as AuthedRequest;
  reqWithAuth.authAccount = account;
  reqWithAuth.authSession = session;
  const lastSeenMs = Date.parse(session.lastSeenAt);
  if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs > 5 * 60 * 1000) {
    const nextSessions = sessions.map((item) =>
      item.id === session.id ? { ...item, lastSeenAt: new Date().toISOString() } : item,
    );
    writeJsonStore(authSessionStoreFile, nextSessions);
  }
  next();
}

function requirePrimaryAccount(req: Request, res: Response, next: NextFunction) {
  const account = (req as AuthedRequest).authAccount;
  if (!account || account.accountType !== 'Primary' || account.roleCode !== 'super_admin') {
    res.status(403).json({ error: '只有主账户可以执行该操作。', errorCode: 'forbidden' });
    return;
  }
  next();
}

const ROLE_PERMISSIONS: Record<RoleCode, AppPermission[]> = {
  super_admin: [
    'templates:manage',
    'materials:manage',
    'story-categories:manage',
    'scan:run',
    'novels:import',
    'novels:delete',
    'novels:process',
    'videos:enqueue',
  ],
  operations_manager: [
    'templates:manage',
    'materials:manage',
    'story-categories:manage',
    'scan:run',
    'novels:import',
    'novels:delete',
    'novels:process',
    'videos:enqueue',
  ],
  editor: [
    'novels:import',
    'novels:process',
    'videos:enqueue',
  ],
  reviewer: [
    'novels:import',
    'novels:process',
    'videos:enqueue',
  ],
  viewer: [
    'novels:import',
    'novels:process',
    'videos:enqueue',
  ],
};

const PERMISSION_LABELS: Record<AppPermission, string> = {
  'templates:manage': '管理 AI/批量模板',
  'materials:manage': '管理素材库',
  'story-categories:manage': '管理全局题材分类',
  'scan:run': '执行扫描任务',
  'novels:import': '下载或导入小说',
  'novels:delete': '删除小说库文件',
  'novels:process': '执行小说处理任务',
  'videos:enqueue': '提交视频生产任务',
};

function requirePermission(permission: AppPermission) {
  return (req: Request, res: Response, next: NextFunction) => {
    const account = (req as AuthedRequest).authAccount;
    if (!account) {
      res.status(401).json({ error: '请先登录。', errorCode: 'unauthorized' });
      return;
    }
    const allowed = ROLE_PERMISSIONS[account.roleCode]?.includes(permission) ?? false;
    if (!allowed) {
      res.status(403).json({
        error: `${account.roleGroup || account.roleCode} 角色暂无权限执行「${PERMISSION_LABELS[permission]}」。`,
        errorCode: 'forbidden',
      });
      return;
    }
    next();
  };
}

function taskCreatorFromRequest(req: Request) {
  const account = (req as AuthedRequest).authAccount;
  return {
    creatorAccountId: account?.id,
    creatorUsername: account?.username,
    creatorNickname: account?.nickname,
  };
}

function sanitizeAccountList(accounts: StoredUserAccount[]) {
  return accounts.map((item) => sanitizeAuthUser(item));
}

function unlinkFileIfExists(file: string) {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    /* 删除附属文件失败不阻塞主文件删除 */
  }
}

export function registerRoutes(app: Application) {
  app.get('/api/health', (_req, res) => {
    const force = String(_req.query.force || '') === '1';
    const cached = getCachedCommandHealth({ force });
    const qimaoEnvState = getEnvConfigState(path.join(qimaoRootDir, '.env'), [
      'QIMAO_ADMIN_ACCOUNT_NAME',
      'QIMAO_ACCESS_KEY',
      'QIMAO_SECRET_KEY',
    ]);
    const paths = [
      { name: '模板制作目录', path: templateDir, ok: fileExists(templateDir) },
      { name: '素材库', path: materialRoot, ok: fileExists(materialRoot) },
      { name: '小说库', path: localNovelDir, ok: fileExists(localNovelDir) },
      { name: '番茄缓存', path: tomatoCacheFile, ok: fileExists(tomatoCacheFile) },
      { name: '七猫脚本目录', path: qimaoScriptsDir, ok: fileExists(qimaoScriptsDir) },
      { name: '七猫输出目录', path: qimaoOutputDir, ok: fileExists(qimaoOutputDir) },
      { name: '输出目录', path: outputDir, ok: fileExists(outputDir) },
    ];
    res.json({
      ok: cached.commands.every((item) => item.ok) && paths.every((item) => item.ok) && qimaoEnvState.ok,
      commands: cached.commands,
      paths,
      configs: [
        {
          name: '七猫 .env',
          file: qimaoEnvState.file,
          ok: qimaoEnvState.ok,
          fileExists: qimaoEnvState.fileExists,
          keys: qimaoEnvState.keys,
        },
      ],
      checkedAt: cached.checkedAt,
      cached: !force,
    });
  });

  app.use('/api', authMiddleware);

  app.post('/api/auth/login', (req, res) => {
    const body = req.body as { username?: unknown; password?: unknown };
    const username = String(body?.username || '').trim();
    const password = String(body?.password || '').trim();
    if (!username || !password) {
      res.status(400).json({ error: '请输入用户名和密码。' });
      return;
    }
    const accounts = listUserAccountsStore();
    const account = accounts.find((item) => item.username.toLowerCase() === username.toLowerCase());
    if (!account || !verifyPassword(account, password)) {
      res.status(401).json({ error: '用户名或密码不正确。', errorCode: 'invalid_credentials' });
      return;
    }
    if (account.status !== 'Active' || account.isActive === false) {
      res.status(403).json({ error: '该账号已停用，请联系主账户处理。', errorCode: 'account_disabled' });
      return;
    }
    const nextAccounts = accounts.map((item) =>
      item.id === account.id ? { ...item, lastLogin: nowText() } : item,
    );
    writeJsonStore(userAccountStoreFile, nextAccounts);
    const sessions = listAuthSessionsStore().filter((item) => item.accountId !== account.id);
    const { token, session } = createSessionRecord(account.id);
    writeJsonStore(authSessionStoreFile, [session, ...sessions]);
    setAuthCookie(res, token);
    const user = sanitizeAuthUser({ ...account, lastLogin: nextAccounts.find((item) => item.id === account.id)?.lastLogin || account.lastLogin });
    const payload: AuthLoginResult = { user };
    res.json(payload);
  });

  app.get('/api/auth/me', (req, res) => {
    const account = (req as AuthedRequest).authAccount;
    if (!account) {
      res.status(401).json({ error: '未登录。', errorCode: 'unauthorized' });
      return;
    }
    const payload: AuthLoginResult = { user: sanitizeAuthUser(account) };
    res.json(payload);
  });

  app.patch('/api/auth/profile', (req, res) => {
    const authAccount = (req as AuthedRequest).authAccount;
    const authSession = (req as AuthedRequest).authSession;
    if (!authAccount || !authSession) {
      res.status(401).json({ error: '未登录。', errorCode: 'unauthorized' });
      return;
    }

    const nicknameRaw = req.body?.nickname;
    const currentPassword = String(req.body?.currentPassword || '').trim();
    const newPassword = String(req.body?.newPassword || '').trim();
    const wantsNicknameUpdate = typeof nicknameRaw !== 'undefined';
    const wantsPasswordUpdate = newPassword.length > 0;
    if (!wantsNicknameUpdate && !wantsPasswordUpdate) {
      res.status(400).json({ error: '请填写要修改的名字或新密码。' });
      return;
    }

    const accounts = listUserAccountsStore();
    const index = accounts.findIndex((item) => item.id === authAccount.id);
    if (index < 0) {
      clearAuthCookie(res);
      res.status(401).json({ error: '登录账号不存在，请重新登录。', errorCode: 'unauthorized' });
      return;
    }

    const current = accounts[index];
    let nextAccount = current;
    if (wantsNicknameUpdate) {
      const nickname = String(nicknameRaw || '').trim();
      if (!nickname) {
        res.status(400).json({ error: '名字不能为空。' });
        return;
      }
      nextAccount = { ...nextAccount, nickname };
    }

    if (wantsPasswordUpdate) {
      if (!currentPassword) {
        res.status(400).json({ error: '请先输入当前密码。' });
        return;
      }
      if (!verifyPassword(current, currentPassword)) {
        res.status(401).json({ error: '当前密码不正确。', errorCode: 'invalid_current_password' });
        return;
      }
      if (newPassword.length < 6) {
        res.status(400).json({ error: '新密码至少需要 6 位。' });
        return;
      }
      nextAccount = {
        ...nextAccount,
        ...createPasswordRecord(newPassword),
      };
    }

    accounts[index] = nextAccount;
    writeJsonStore(userAccountStoreFile, accounts);
    if (wantsPasswordUpdate) {
      const nextSessions = listAuthSessionsStore().filter(
        (item) => item.accountId !== current.id || item.id === authSession.id,
      );
      writeJsonStore(authSessionStoreFile, nextSessions);
    }
    res.json({ user: sanitizeAuthUser(nextAccount) } satisfies AuthLoginResult);
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = readSessionToken(req);
    const sessions = listAuthSessionsStore();
    const nextSessions = token
      ? sessions.filter((item) => item.tokenHash !== hashSessionToken(token))
      : sessions;
    if (nextSessions.length !== sessions.length) {
      writeJsonStore(authSessionStoreFile, nextSessions);
    }
    clearAuthCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/assets', (req, res) => {
    try {
      const resolved = resolveWhitelistedAssetPath({
        id: req.query.id,
        path: req.query.path,
      });
      if (!fs.existsSync(resolved)) {
        res.status(404).json({ error: '素材未找到' });
        return;
      }
      res.sendFile(resolved);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '素材路径无效' });
    }
  });

  app.get('/api/ai-templates', (_req, res) => {
    res.json(listAiTemplatesStore());
  });

  app.get('/api/batch-video-templates', (_req, res) => {
    res.json(listBatchVideoTemplatesStore());
  });

  app.post('/api/batch-video-templates', requirePermission('templates:manage'), (req, res) => {
    const body = req.body as Partial<BatchVideoTemplate>;
    const name = String(body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: '模板名称不能为空。' });
      return;
    }
    const templates = listBatchVideoTemplatesStore();
    const now = nowText();
    const nextItem: BatchVideoTemplate = {
      id: String(body?.id || `BVT${Date.now()}`),
      name,
      config: normalizeBatchVideoTemplateConfig(body?.config),
      createdAt: String(body?.createdAt || now),
      updatedAt: now,
    };
    templates.unshift(nextItem);
    writeJsonStore(batchVideoTemplateStoreFile, templates);
    res.status(201).json(nextItem);
  });

  app.post('/api/ai-templates', requirePermission('templates:manage'), (req, res) => {
    const body = req.body as Partial<AIPromptTemplate>;
    const name = String(body?.name || '').trim();
    const prompt = String(body?.prompt || '').trim();
    const type = body?.type === 'Summary' ? 'Summary' : 'Rewrite';
    if (!name || !prompt) {
      res.status(400).json({ error: '模板名称和提示词不能为空。' });
      return;
    }

    const templates = listAiTemplatesStore();
    const nextItem: AIPromptTemplate = {
      id: String(body?.id || `TPL${Date.now()}`),
      name,
      type,
      prompt,
      weight: Number.isFinite(Number(body?.weight)) ? Number(body?.weight) : 0,
      isActive: body?.isActive !== false,
      remark: String(body?.remark || ''),
      createdAt: String(body?.createdAt || nowText()),
    };
    templates.unshift(nextItem);
    writeJsonStore(aiTemplateStoreFile, templates);
    res.status(201).json(nextItem);
  });

  app.put('/api/ai-templates/:id', requirePermission('templates:manage'), (req, res) => {
    const id = String(req.params.id || '').trim();
    const body = req.body as Partial<AIPromptTemplate>;
    const templates = listAiTemplatesStore();
    const index = templates.findIndex((item) => item.id === id);
    if (index < 0) {
      res.status(404).json({ error: '模板不存在。' });
      return;
    }
    const current = templates[index];
    const nextItem: AIPromptTemplate = {
      ...current,
      ...body,
      id: current.id,
      name: String(body?.name ?? current.name).trim(),
      prompt: String(body?.prompt ?? current.prompt).trim(),
      remark: String(body?.remark ?? current.remark ?? ''),
      type: body?.type === 'Summary' ? 'Summary' : body?.type === 'Rewrite' ? 'Rewrite' : current.type,
      weight: Number.isFinite(Number(body?.weight)) ? Number(body?.weight) : current.weight,
      isActive: body?.isActive == null ? current.isActive : Boolean(body.isActive),
      createdAt: current.createdAt,
    };
    if (!nextItem.name || !nextItem.prompt) {
      res.status(400).json({ error: '模板名称和提示词不能为空。' });
      return;
    }
    templates[index] = nextItem;
    writeJsonStore(aiTemplateStoreFile, templates);
    res.json(nextItem);
  });

  app.delete('/api/ai-templates', requirePermission('templates:manage'), (req, res) => {
    const ids = Array.from(
      new Set(
        String(req.query.ids || (req as any).body?.ids || '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    );
    if (ids.length === 0) {
      res.status(400).json({ error: '请选择要删除的模板。' });
      return;
    }
    const templates = listAiTemplatesStore();
    const filtered = templates.filter((item) => !ids.includes(item.id));
    writeJsonStore(aiTemplateStoreFile, filtered);
    res.json({ deleted: templates.length - filtered.length });
  });

  app.post('/api/novels/ai-rewrite', requirePermission('novels:process'), (req, res) => {
    const templateId = String(req.body?.templateId || '').trim();
    const requestedBooks = Array.isArray(req.body?.books) ? req.body.books : [];
    if (!templateId) {
      res.status(400).json({ error: '请先选择 AI 改写模板。' });
      return;
    }
    if (requestedBooks.length === 0) {
      res.status(400).json({ error: '请先选择要改写的小说。' });
      return;
    }

    const template = listAiTemplatesStore().find((item) => item.id === templateId);
    if (!template) {
      res.status(404).json({ error: '未找到对应的 AI 改写模板。' });
      return;
    }
    if (template.type !== 'Rewrite') {
      res.status(400).json({ error: '当前仅支持改写模板，暂不支持总结模板。' });
      return;
    }
    if (template.isActive === false) {
      res.status(400).json({ error: '该模板当前已停用，请先启用后再改写。' });
      return;
    }

    const missingBooks: string[] = [];
    const tasks: RuntimeTask[] = [];
    let dedupedCount = 0;

    for (const book of requestedBooks) {
      const bookName = String(book?.bookName || book?.title || book?.name || '').trim();
      const bookId = normalizeSourceBookId(String(book?.bookId || book?.id || book?.sourceBookId || ''));
      const platform = normalizePlatformLabel(book?.platform);
      const matchedNovel = findLocalNovelMatch(bookName || bookId, bookId, platform || String(book?.platform || ''), {
        preferredSource: 'rewrite',
      });
      if (!matchedNovel) {
        missingBooks.push(bookName || bookId || '未命名小说');
        continue;
      }
      const { task, deduped } = enqueueAiRewriteTask({
        title: `AI改写：${matchedNovel.title}`,
        originalFile: matchedNovel.file,
        templateId: template.id,
        templateName: template.name,
        prompt: template.prompt,
        sourceBookId: matchedNovel.sourceId,
        bookTitle: matchedNovel.title,
      });
      tasks.push(task);
      if (deduped) dedupedCount += 1;
    }

    if (tasks.length === 0) {
      res.status(404).json({
        error: missingBooks.length > 0 ? `未在小说库中找到这些书：${missingBooks.join('、')}` : '没有可提交的改写任务。',
      });
      return;
    }

    res.status(202).json({
      total: tasks.length,
      tasks,
      deduped: dedupedCount,
      missingBooks,
    });
  });

  app.get('/api/accounts', requirePrimaryAccount, (_req, res) => {
    res.json(sanitizeAccountList(listUserAccountsStore()));
  });

  app.post('/api/accounts', requirePrimaryAccount, (req, res) => {
    const body = req.body as Partial<UserAccount> & { password?: unknown };
    const authAccount = (req as AuthedRequest).authAccount;
    const username = String(body?.username || '').trim();
    const nickname = String(body?.nickname || '').trim();
    if (!username || !nickname) {
      res.status(400).json({ error: '用户名和昵称不能为空。' });
      return;
    }
    const accounts = listUserAccountsStore();
    if (accounts.some((item) => item.username.toLowerCase() === username.toLowerCase())) {
      res.status(400).json({ error: '用户名已存在，请换一个。' });
      return;
    }
    const initialPassword = String(body?.password || '').trim() || generateTemporaryPassword();
    const passwordRecord = createPasswordRecord(initialPassword);
    const createdAt = String(body?.createdAt || nowText());
    const nextItem: StoredUserAccount = {
      id: String(body?.id || nextNumericId(accounts)),
      username,
      nickname,
      roleGroup: String(body?.roleGroup || '子账号'),
      roleCode: body?.roleCode === 'operations_manager' || body?.roleCode === 'reviewer' || body?.roleCode === 'viewer' ? body.roleCode : 'editor',
      accountType: 'SubAccount',
      parentAccountId: authAccount?.id || '1',
      avatarUrl: body?.avatarUrl,
      teamLeader: authAccount?.username || DEFAULT_PRIMARY_USERNAME,
      email: String(body?.email || ''),
      mobile: String(body?.mobile || ''),
      lastLogin: '-',
      createdAt,
      isActive: body?.isActive !== false,
      status: body?.isActive === false ? 'Disabled' : 'Active',
      ...passwordRecord,
    };
    accounts.unshift(nextItem);
    writeJsonStore(userAccountStoreFile, accounts);
    res.status(201).json({ account: sanitizeAuthUser(nextItem), initialPassword });
  });

  app.put('/api/accounts/:id', requirePrimaryAccount, (req, res) => {
    const id = String(req.params.id || '').trim();
    const body = req.body as Partial<UserAccount>;
    const accounts = listUserAccountsStore();
    const index = accounts.findIndex((item) => item.id === id);
    if (index < 0) {
      res.status(404).json({ error: '账号不存在。' });
      return;
    }
    const current = accounts[index];
    const username = String(body?.username ?? current.username).trim();
    const nickname = String(body?.nickname ?? current.nickname).trim();
    if (!username || !nickname) {
      res.status(400).json({ error: '用户名和昵称不能为空。' });
      return;
    }
    if (
      accounts.some((item, itemIndex) => itemIndex !== index && item.username.toLowerCase() === username.toLowerCase())
    ) {
      res.status(400).json({ error: '用户名已存在，请换一个。' });
      return;
    }
    const nextStatus = current.accountType === 'Primary'
      ? 'Active'
      : body?.status === 'Disabled' || body?.isActive === false
        ? 'Disabled'
        : 'Active';
    const nextItem: StoredUserAccount = {
      ...current,
      username,
      nickname,
      roleGroup: String(body?.roleGroup ?? current.roleGroup),
      roleCode:
        body?.roleCode === 'operations_manager' || body?.roleCode === 'reviewer' || body?.roleCode === 'viewer' || body?.roleCode === 'editor'
          ? body.roleCode
          : current.roleCode,
      email: String(body?.email ?? current.email ?? ''),
      mobile: String(body?.mobile ?? current.mobile ?? ''),
      avatarUrl: body?.avatarUrl ?? current.avatarUrl,
      teamLeader: current.accountType === 'Primary' ? 'system' : String(body?.teamLeader ?? current.teamLeader),
      status: nextStatus,
      isActive: nextStatus === 'Active',
    };
    accounts[index] = nextItem;
    writeJsonStore(userAccountStoreFile, accounts);
    res.json(sanitizeAuthUser(nextItem));
  });

  app.get('/api/accounts/:id/password', requirePrimaryAccount, (req, res) => {
    const id = String(req.params.id || '').trim();
    const accounts = listUserAccountsStore();
    const account = accounts.find((item) => item.id === id);
    if (!account) {
      res.status(404).json({ error: '账号不存在。' });
      return;
    }
    const password =
      typeof account.passwordPlaintext === 'string' && account.passwordPlaintext.trim()
        ? account.passwordPlaintext
        : null;
    res.json({
      account: sanitizeAuthUser(account),
      available: Boolean(password),
      password,
      message: password ? '' : '当前账号仍是旧版仅哈希存储密码，暂时无法回显；请先修改一次密码后再查看。',
    });
  });

  app.put('/api/accounts/:id/password', requirePrimaryAccount, (req, res) => {
    const id = String(req.params.id || '').trim();
    const nextPassword = String(req.body?.password || '').trim();
    if (!nextPassword) {
      res.status(400).json({ error: '新密码不能为空。' });
      return;
    }
    const accounts = listUserAccountsStore();
    const index = accounts.findIndex((item) => item.id === id);
    if (index < 0) {
      res.status(404).json({ error: '账号不存在。' });
      return;
    }
    accounts[index] = {
      ...accounts[index],
      ...createPasswordRecord(nextPassword),
    };
    writeJsonStore(userAccountStoreFile, accounts);
    invalidateAccountSessions(accounts[index].id);
    res.json({
      account: sanitizeAuthUser(accounts[index]),
      password: nextPassword,
    });
  });

  app.post('/api/accounts/:id/reset-password', requirePrimaryAccount, (req, res) => {
    const id = String(req.params.id || '').trim();
    const accounts = listUserAccountsStore();
    const index = accounts.findIndex((item) => item.id === id);
    if (index < 0) {
      res.status(404).json({ error: '账号不存在。' });
      return;
    }
    const current = accounts[index];
    if (current.accountType === 'Primary') {
      res.status(400).json({ error: '主账户请直接使用登录密码，不支持在这里重置。' });
      return;
    }
    const temporaryPassword = generateTemporaryPassword();
    accounts[index] = {
      ...current,
      ...createPasswordRecord(temporaryPassword),
    };
    writeJsonStore(userAccountStoreFile, accounts);
    invalidateAccountSessions(current.id);
    res.json({ account: sanitizeAuthUser(accounts[index]), temporaryPassword });
  });

  app.post('/api/accounts/:id/toggle-status', requirePrimaryAccount, (req, res) => {
    const id = String(req.params.id || '').trim();
    const accounts = listUserAccountsStore();
    const index = accounts.findIndex((item) => item.id === id);
    if (index < 0) {
      res.status(404).json({ error: '账号不存在。' });
      return;
    }
    const current = accounts[index];
    if (current.accountType === 'Primary') {
      res.status(400).json({ error: '主账户不能停用。' });
      return;
    }
    const nextStatus = current.status === 'Active' ? 'Disabled' : 'Active';
    accounts[index] = {
      ...current,
      status: nextStatus,
      isActive: nextStatus === 'Active',
    };
    writeJsonStore(userAccountStoreFile, accounts);
    if (nextStatus === 'Disabled') {
      const nextSessions = listAuthSessionsStore().filter((item) => item.accountId !== current.id);
      writeJsonStore(authSessionStoreFile, nextSessions);
    }
    res.json(sanitizeAuthUser(accounts[index]));
  });

  app.delete('/api/accounts', requirePrimaryAccount, (req, res) => {
    const ids = Array.from(
      new Set(
        String(req.query.ids || (req as any).body?.ids || '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    );
    if (ids.length === 0) {
      res.status(400).json({ error: '请选择要删除的账号。' });
      return;
    }
    const accounts = listUserAccountsStore();
    const deletableIds = new Set(
      accounts
        .filter((item) => ids.includes(item.id) && item.accountType !== 'Primary')
        .map((item) => item.id),
    );
    const filtered = accounts.filter((item) => !deletableIds.has(item.id));
    writeJsonStore(userAccountStoreFile, filtered);
    if (deletableIds.size > 0) {
      const nextSessions = listAuthSessionsStore().filter((item) => !deletableIds.has(item.accountId));
      writeJsonStore(authSessionStoreFile, nextSessions);
    }
    res.json({ deleted: accounts.length - filtered.length });
  });

  app.get('/api/distribution-records', (_req, res) => {
    res.json(listDistributionRecordsStore());
  });

  app.get('/api/runtime/stream', registerSseStreamRoute(() => getHasActiveRuntimeWork()));

  app.post('/api/tomato/scan', requirePermission('scan:run'), (_req, res) => {
    const task = startScriptTask({
      title: '番茄短篇全量扫描',
      cwd: tomatoSystemDir,
      args: ['short_story_monitor.py'],
      category: '番茄监控',
      kind: 'scan',
    });
    res.status(202).json(task);
  });

  app.post('/api/qimao/scan', requirePermission('scan:run'), (req, res) => {
    const payload = (req.body || req.query || {}) as Partial<QimaoScanRequest>;
    const targetDate = String(payload.date || localDateText()).slice(0, 10);
    const minWordCount = Number(payload.minWordCount || 0);
    const pageSize = Number(payload.pageSize || 100);
    const chapters = Number(payload.chapters || 3);
    const channel = String(payload.channel || 'all').trim();
    const args = ['scan_today.py', '--date', targetDate];
    if (Number.isFinite(minWordCount) && minWordCount > 0) {
      args.push('--min-word-count', String(Math.floor(minWordCount)));
    }
    if (Number.isFinite(pageSize) && pageSize > 0) {
      args.push('--page-size', String(Math.floor(pageSize)));
    }
    if (Number.isFinite(chapters) && chapters > 0) {
      args.push('--chapters', String(Math.floor(chapters)));
    }
    if (channel && channel !== 'all') {
      args.push('--channel', channel);
    }
    const task = startScriptTask({
      title: `七猫今日新书扫描（${targetDate}）`,
      cwd: qimaoScriptsDir,
      args,
      category: '七猫监控',
      platform: '七猫',
      kind: 'scan',
    });
    res.status(202).json(task);
  });

  const novelMonitorListHandler = (req: any, res: any) => {
    try {
      const source = String(req.query.source || 'All');
      const date = String(req.query.date || localDateText()).slice(0, 10);
      const minWordCount = Number(req.query.minWordCount || 0);
      const maxWordCount = Number(req.query.maxWordCount || 0);
      res.json(listMonitorBooks({ source, date, minWordCount, maxWordCount }));
    } catch (error) {
      console.error('/api/novels/monitor', error);
      res.status(500).json({ error: error instanceof Error ? error.message : '服务内部错误' });
    }
  };

  app.get('/api/novels/monitor', novelMonitorListHandler);
  app.get('/api/tomato/monitor-books', novelMonitorListHandler);

  const novelLocalListHandler = (req: any, res: any) => {
    try {
      const source = String(req.query.source || 'All');
      const date = String(req.query.date || '');
      const minWordCount = Number(req.query.minWordCount || 0);
      const maxWordCount = Number(req.query.maxWordCount || 0);
      const list = listLocalNovelBooks().filter((book: any) => {
        if (source !== 'All' && book.source !== source) return false;
        if (date && !String(book.onShelfTime || '').startsWith(date) && !String(book.firstSeen || '').startsWith(date)) {
          return false;
        }
        if (minWordCount && book.wordCount < minWordCount) return false;
        if (maxWordCount && book.wordCount > maxWordCount) return false;
        return true;
      });
      list.sort((a: any, b: any) => novelBookRecencyMs(b) - novelBookRecencyMs(a));
      res.json(list);
    } catch (error) {
      console.error('/api/novels/library', error);
      res.status(500).json({ error: error instanceof Error ? error.message : '服务内部错误' });
    }
  };
  app.get('/api/novels/library', novelLocalListHandler);
  app.get('/api/tomato/local-books', novelLocalListHandler);

  app.delete('/api/novels/library/:id', requirePermission('novels:delete'), (req, res) => {
    try {
      const originalBookId = String(req.params.id || '').trim();
      if (!originalBookId) {
        res.status(400).json({ error: '缺少小说 ID。' });
        return;
      }
      const titleFallback = String(req.query.title || '').trim();
      const originalFile =
        resolveNovelFileByClientId_param(originalBookId) ||
        findNovelContentFileLegacyScan(originalBookId) ||
        (titleFallback
          ? resolveNovelFileByClientId_param(titleFallback) || findNovelContentFileLegacyScan(titleFallback)
          : null);
      if (!originalFile) {
        res.status(404).json({ error: '未找到要删除的小说文件。' });
        return;
      }
      const resolved = safeRelative(localNovelDir, originalFile);
      const deletedFiles = [resolved];
      const sidecarFile = sidecarPathForNovelTxt(resolved);
      const aiChapterMarkerFile = aiChapterMarkerPathForNovelTxt(resolved);
      const aiRewriteMetaFile = aiRewriteMetaPathForNovelTxt(resolved);
      const aiRewriteTextFile = aiRewriteTextPathForNovelTxt(resolved);

      fs.unlinkSync(resolved);
      for (const file of [sidecarFile, aiChapterMarkerFile, aiRewriteMetaFile, aiRewriteTextFile]) {
        if (fs.existsSync(file)) deletedFiles.push(file);
        unlinkFileIfExists(file);
      }
      invalidateNovelPathIndex();
      res.json({
        ok: true,
        deleted: true,
        deletedFiles: deletedFiles.map((file) => path.basename(file)),
      });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '删除小说失败' });
    }
  });

  app.post('/api/novels/import-to-library', requirePermission('novels:import'), (req, res) => {
    const requestedBooks = Array.isArray(req.body?.books) ? req.body.books : [];
    if (requestedBooks.length === 0) {
      res.status(400).json({ error: '请选择要放到小说库的新书。' });
      return;
    }

    const fanqieBooks = requestedBooks.filter((book: any) => String(book?.source || 'Fanqie') === 'Fanqie');
    const qimaoBooks = requestedBooks.filter((book: any) => String(book?.source || '') === 'QiMao');
    const tasks: RuntimeTask[] = [];
    const importedFiles: string[] = [];

    try {
      if (qimaoBooks.length > 0) {
        let seq = nextNovelSeq();
        for (const book of qimaoBooks) {
          importedFiles.push(copyQimaoBookToLibrary(book, seq));
          seq += 1;
        }
      }

      if (fanqieBooks.length > 0) {
        const selectedBookIds: string[] = Array.from(
          new Set<string>(
            fanqieBooks
              .map((book: any) => normalizeSourceBookId(String(book?.bookId || book?.id || book?.sourceBookId || '')))
              .filter((bookId): bookId is string => Boolean(bookId)),
          ),
        );
        if (selectedBookIds.length === 0) {
          throw new Error('当前选中的番茄书籍没有可下载的 book_id。');
        }
        const selectedTitles = fanqieBooks
          .map((book: any) => String(book?.bookName || book?.name || '').trim())
          .filter(Boolean);
        const summary = selectedTitles.slice(0, 3).join('、');
        const titleSuffix = selectedTitles.length > 3 ? '等' : '';
        tasks.push(
          startScriptTask({
            title: `放到小说库：番茄正文（${selectedBookIds.length} 本）`,
            cwd: tomatoSystemDir,
            args: [
              'download_selected_books.py',
              '--output',
              localNovelDir,
              ...selectedBookIds.flatMap((bookId) => ['--book-id', bookId]),
            ],
            bookTitle: summary ? `${summary}${titleSuffix}` : `选中 ${selectedBookIds.length} 本`,
            chapterTitle: '用户勾选入库',
            category: '小说入库',
            platform: '番茄',
          }),
        );
      }

      res.status(tasks.length > 0 ? 202 : 200).json({
        imported: importedFiles.length,
        files: importedFiles,
        tasks,
      });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '入库失败' });
    }
  });

  /**
   * 对小说库中已存在的 .txt 用本地 Python + 大模型做「AI 切章」，仅生成章节 sidecar，不改原始 txt。
   * 放在含动态段 `/api/novels/:id/...` 之前，避免旧版 Express / 路由顺序导致未匹配。
   * 需：批量制作/ai_novel_chapter 已配 .env、本机有 python3；耗时与字数相关（可能数分钟）。
   */
  app.post('/api/novels/ai-chapter-split', requirePermission('novels:process'), (req, res) => {
    try {
      if (String(process.env.ENABLE_AI_CHAPTER_API || '1') !== '1') {
        res.status(403).json({ error: '已禁用 AI 切章（ENABLE_AI_CHAPTER_API≠1）' });
        return;
      }
      const bookId = String((req.body as { bookId?: string } | null)?.bookId || '').trim();
      if (!bookId) {
        res.status(400).json({ error: '请提供 bookId（与「IAP 书籍 ID」/小说库一致）' });
        return;
      }
      const fromIndex = resolveNovelFileByClientId_param(bookId);
      const originalFile = fromIndex || findNovelContentFileLegacyScan(bookId);
      if (!originalFile) {
        res.status(404).json({ error: '未在小说库中找到对应 txt', hint: describeAiNovelScript() });
        return;
      }
      const preferred = loadPreferredNovelSource(originalFile);
      const matchedFile = preferred.file;
      const raw = preferred.content;
      if (!raw.trim()) {
        res.status(400).json({ error: '该文件无正文' });
        return;
      }
      const { task, deduped } = enqueueAiChapterTask({
        title: `AI切章：${path.basename(matchedFile, path.extname(matchedFile))}`,
        sourceFile: matchedFile,
        sourceBookId: bookId,
        bookTitle: path.basename(matchedFile, path.extname(matchedFile)),
      });
      res.status(202).json({
        total: 1,
        tasks: [task],
        deduped,
        script: describeAiNovelScript(),
      });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'AI 切章失败' });
    }
  });

  app.get('/api/novels/:id/rewrite', (req, res) => {
    try {
      const originalBookId = String(req.params.id || '');
      const fromIndex = resolveNovelFileByClientId_param(originalBookId);
      const originalFile = fromIndex || findNovelContentFileLegacyScan(originalBookId);
      if (!originalFile) {
        res.status(404).json({ error: '未找到小说' });
        return;
      }
      const rewriteMeta = readAiRewriteMeta(originalFile);
      if (!rewriteMeta) {
        res.status(404).json({ error: '当前没有 AI 改写版正文。' });
        return;
      }
      const content = fs.readFileSync(rewriteMeta.rewriteFile, 'utf-8').replace(/^\uFEFF/, '');
      res.json({ content, meta: rewriteMeta });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '读取 AI 改写版正文失败' });
    }
  });

  app.put('/api/novels/:id/rewrite', requirePermission('novels:process'), (req, res) => {
    try {
      const originalBookId = String(req.params.id || '');
      const nextContent = String(req.body?.content || '').replace(/^\uFEFF/, '').trim();
      if (!nextContent) {
        res.status(400).json({ error: '改写版正文不能为空。' });
        return;
      }
      const fromIndex = resolveNovelFileByClientId_param(originalBookId);
      const originalFile = fromIndex || findNovelContentFileLegacyScan(originalBookId);
      if (!originalFile) {
        res.status(404).json({ error: '未找到小说' });
        return;
      }
      const existingMeta = readAiRewriteMeta(originalFile);
      const meta = writeAiRewriteForNovelTxt(originalFile, {
        content: nextContent,
        templateId: existingMeta?.templateId || 'manual',
        templateName: existingMeta?.templateName || '手动编辑',
        prompt: existingMeta?.prompt || '手动编辑 AI 改写版正文',
        preserveCreatedAt: existingMeta?.createdAt,
      });
      invalidateNovelPathIndex();
      res.json({ ok: true, meta });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '保存 AI 改写版正文失败' });
    }
  });

  app.post('/api/tomato/download', requirePermission('novels:import'), (req, res) => {
    const requestedBooks = Array.isArray(req.body?.books) ? req.body.books : [];
    const selectedBookIds: string[] = Array.from(
      new Set(
        requestedBooks
          .map((book: any) => normalizeSourceBookId(String(book?.bookId || book?.id || '')))
          .filter((bookId): bookId is string => Boolean(bookId)),
      ),
    );

    if (requestedBooks.length > 0 && selectedBookIds.length === 0) {
      res.status(400).json({ error: '当前选中的书籍没有可下载的番茄 book_id。' });
      return;
    }

    if (selectedBookIds.length > 0) {
      const selectedTitles = requestedBooks
        .map((book: any) => String(book?.bookName || book?.name || '').trim())
        .filter(Boolean);
      const summary = selectedTitles.slice(0, 3).join('、');
      const titleSuffix = selectedTitles.length > 3 ? '等' : '';
      const task = startScriptTask({
        title: `下载选中番茄正文（${selectedBookIds.length} 本）`,
        cwd: tomatoSystemDir,
        args: [
          'download_selected_books.py',
          '--output',
          localNovelDir,
          ...selectedBookIds.flatMap((bookId) => ['--book-id', bookId]),
        ],
        bookTitle: summary ? `${summary}${titleSuffix}` : `选中 ${selectedBookIds.length} 本`,
        chapterTitle: '用户勾选入库',
        category: '小说入库',
        platform: '番茄',
      });
      res.status(202).json(task);
      return;
    }

    const mode = req.body?.mode === 'today30' ? 'today30' : 'top20';
    const script = mode === 'today30' ? 'download_30_today.py' : 'download_top20_over13k.py';
    const task = startScriptTask({
      title: mode === 'today30' ? '下载今日 30 本番茄新书' : '下载 13k+ 番茄 TOP20',
      cwd: tomatoSystemDir,
      args: [script],
      bookTitle: mode === 'today30' ? '今日上架新书' : '13k+ 新书榜',
      chapterTitle: '固定下载任务',
      category: '小说入库',
      platform: '番茄',
    });
    res.status(202).json(task);
  });

  app.get('/api/materials', (_req, res) => {
    res.json(listMaterials());
  });

  app.get('/api/story-material-categories', (_req, res) => {
    res.json({ categories: loadStoryCategories() });
  });

  app.put('/api/story-material-categories', requirePermission('story-categories:manage'), (req, res) => {
    try {
      const body = req.body as { categories?: unknown };
      const categories = replaceStoryCategories({ categories: Array.isArray(body?.categories) ? body.categories : [] });
      res.json({ categories });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '保存全局题材分类失败。' });
    }
  });

  app.post(
    '/api/materials/upload',
    requirePermission('materials:manage'),
    (req, res, next) => {
      const release = tryAcquireMaterialUploadSlot();
      if (!release) {
        const { active, limit } = getMaterialUploadGuardState();
        res.status(429).json({
          error: `当前正在处理 ${active}/${limit} 个素材上传任务，请稍后再试，避免多人同时上传把机器打满。`,
          errorCode: 'upload_queue_full',
        });
        return;
      }
      let released = false;
      const releaseOnce = () => {
        if (released) return;
        released = true;
        release();
      };
      res.once('finish', releaseOnce);
      res.once('close', releaseOnce);
      materialUploadMulter.array('files', 100)(req, res, (err: unknown) => {
        if (err) {
          const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: string }).code) : '';
          if (code === 'LIMIT_FILE_SIZE') {
            res.status(400).json({ error: '单个文件超过 200MB 限制。' });
            return;
          }
          res.status(400).json({ error: '上传数据无效，请重试。' });
          return;
        }
        next();
      });
    },
    (req, res) => {
      materialUploadHandler(req, res);
    },
  );

  app.patch(
    '/api/materials/:id',
    requirePermission('materials:manage'),
    (req, res, next) => {
      const release = tryAcquireMaterialUploadSlot();
      if (!release) {
        const { active, limit } = getMaterialUploadGuardState();
        res.status(429).json({
          error: `当前正在处理 ${active}/${limit} 个素材替换任务，请稍后再试，避免多人同时上传把机器打满。`,
          errorCode: 'upload_queue_full',
        });
        return;
      }
      let released = false;
      const releaseOnce = () => {
        if (released) return;
        released = true;
        release();
      };
      res.once('finish', releaseOnce);
      res.once('close', releaseOnce);
      materialUploadMulter.single('file')(req, res, (err: unknown) => {
        if (err) {
          const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: string }).code) : '';
          if (code === 'LIMIT_FILE_SIZE') {
            res.status(400).json({ error: '替换文件超过 200MB 限制。' });
            return;
          }
          res.status(400).json({ error: '编辑素材数据无效，请重试。' });
          return;
        }
        next();
      });
    },
    (req, res) => {
      materialUpdateHandler(req, res);
    },
  );

  app.delete('/api/materials/:id', requirePermission('materials:manage'), (req, res) => {
    materialDeleteHandler(req, res);
  });

  app.get('/api/videos/task-nos', async (req, res) => {
    const requestedBookName = String(req.query.bookName || '').trim();
    const requestedBookId = normalizeSourceBookId(String(req.query.bookId || ''));
    const contentSource = parseVideoContentSource(req.query.contentSource, 'original');
    if (!requestedBookName && !requestedBookId) {
      res.status(400).json({ error: '请先填写小说名称或书籍 ID。' });
      return;
    }
    const platformBody = normalizePlatformLabel(req.query.platform);
    const matchedNovel = findLocalNovelMatch(
      requestedBookName || requestedBookId,
      requestedBookId,
      platformBody || String(req.query.platform || ''),
      { preferredSource: contentSource },
    );
    if (!matchedNovel) {
      res.status(404).json({
        error: `素材库/小说库 中未找到《${requestedBookName || requestedBookId}》的正文文件，请先放到小说库。`,
      });
      return;
    }
    try {
      const layoutRaw = String(req.query.layout || '').trim();
      let layout = undefined;
      if (layoutRaw) {
        try {
          layout = parseVideoLayout({ layout: JSON.parse(layoutRaw) });
        } catch {
          layout = undefined;
        }
      }
      const taskNos = await listBatchSopTaskNosAsync(
        matchedNovel.seq,
        matchedNovel.renderFile || matchedNovel.file,
        layout,
      );
      res.json({
        bookName: matchedNovel.title,
        bookId: matchedNovel.sourceId,
        taskNos,
      });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : '读取可制作章节失败',
      });
    }
  });

  app.post('/api/videos/tasks', requirePermission('videos:enqueue'), (req, res) => {
    const requestedBookName = String(req.body?.bookName || '').trim();
    const requestedBookId = normalizeSourceBookId(String(req.body?.bookId || ''));
    const requestedRawContent = String(req.body?.rawContent || '');
    const backgroundId = parseOptionalMaterialId(req.body, 'backgroundId');
    const topLayerId = parseOptionalMaterialId(req.body, 'topLayerId');
    const endFrameId = parseOptionalMaterialId(req.body, 'endFrameId');
    const bgmId = parseOptionalMaterialId(req.body, 'bgmId');
    const baseChapter = String(req.body?.chapterTitle || '').trim();
    const hasRawContent = requestedRawContent.trim().length > 0;
    const contentSource = parseVideoContentSource(req.body?.contentSource, 'original');

    if (!requestedBookName && !requestedBookId && !hasRawContent) {
      res.status(400).json({ error: '请选择小说，填写小说名称 / 书籍 ID，或在右侧粘贴小说正文后再创建任务。' });
      return;
    }

    const platformBody = normalizePlatformLabel(req.body?.platform);
    let matchedNovel = findLocalNovelMatch(
      requestedBookName || requestedBookId,
      requestedBookId,
      platformBody || String(req.body?.platform || ''),
      { preferredSource: contentSource },
    );
    if (hasRawContent) {
      matchedNovel = upsertManualNovelToLibrary({
        bookName: requestedBookName || undefined,
        bookId: requestedBookId || undefined,
        rawContent: requestedRawContent,
      });
    }
    if (!matchedNovel) {
      res.status(404).json({
        error: `素材库/小说库 中未找到《${requestedBookName || requestedBookId}》的正文文件，请先放到小说库。`,
      });
      return;
    }

    const platform = hasRawContent
      ? (platformBody || platformLabelFromSource(matchedNovel.source))
      : (platformLabelFromSource(matchedNovel.source) || platformBody);
    const layout = parseVideoLayout(req.body);
    const maxRenderTasks = parseMaxRenderTasks(req.body);
    const chapterNos = parseChapterNos(req.body);
    try {
      const creator = taskCreatorFromRequest(req);
      const task = enqueueVideoBookTask({
        title: `视频生产：${matchedNovel.title}`,
        matchedNovel,
        platform,
        queueCategory: '视频创建队列',
        renderCategory: '视频生产',
        contentSource,
        chapterTitle: baseChapter || '等待拆分',
        backgroundId,
        topLayerId,
        endFrameId,
        bgmId,
        layout,
        chapterNos,
        maxRenderTasks,
        ...creator,
      });
      res.status(202).json({ total: 1, tasks: [task] });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : '素材参数无效',
      });
    }
  });

  app.post('/api/videos/tasks/batch', requirePermission('videos:enqueue'), (req, res) => {
    const books = Array.isArray(req.body?.books) ? req.body.books : [];
    const backgroundId = parseOptionalMaterialId(req.body, 'backgroundId');
    const topLayerId = parseOptionalMaterialId(req.body, 'topLayerId');
    const endFrameId = parseOptionalMaterialId(req.body, 'endFrameId');
    const bgmId = parseOptionalMaterialId(req.body, 'bgmId');
    const layout = parseVideoLayout(req.body);
    const maxRenderTasks = parseMaxRenderTasks(req.body);
    const contentSource = parseVideoContentSource(req.body?.contentSource, 'original');
    if (books.length === 0) {
      res.status(400).json({ error: '未选择任何书籍' });
      return;
    }

    const missingBooks: string[] = [];
    const taskInputs = books.flatMap((book: any, index: number) => {
      const bookName = String(book.bookName || book.title || '').trim();
      const bookId = normalizeSourceBookId(String(book.bookId || book.id || ''));
      if (!bookName && !bookId) {
        missingBooks.push(`第 ${index + 1} 本小说缺少书名与书籍 ID`);
        return [];
      }

      const bookPlatform = normalizePlatformLabel(book.platform);
      const matchedNovel = findLocalNovelMatch(bookName || bookId, bookId, bookPlatform || String(book.platform || ''), {
        preferredSource: contentSource,
      });
      if (!matchedNovel) {
        missingBooks.push(bookName || bookId);
        return [];
      }
      return [
        {
          book,
          bookName: matchedNovel.title,
          matchedNovel,
          platform: platformLabelFromSource(matchedNovel.source) || bookPlatform,
        },
      ];
    });

    if (missingBooks.length > 0) {
      res.status(404).json({
        error: `以下小说缺少本地正文文件，未提交制作：${missingBooks.join('、')}。请先放到 素材库/小说库。`,
        missingBooks,
      });
      return;
    }

    try {
      const creator = taskCreatorFromRequest(req);
      const tasks = taskInputs.map(({ bookName, matchedNovel, platform }) =>
        enqueueVideoBookTask({
          title: `视频生产：${bookName}`,
          matchedNovel,
          platform,
          queueCategory: '批量视频生产队列',
          renderCategory: '批量视频生产',
          contentSource,
          chapterTitle: '等待拆分',
          backgroundId,
          topLayerId,
          endFrameId,
          bgmId,
          layout,
          maxRenderTasks,
          ...creator,
        }),
      );

      res.status(202).json({ total: tasks.length, tasks });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : '素材参数无效',
      });
    }
  });

  app.get('/api/videos/tasks', (_req, res) => {
    res.json(listVideoTasks());
  });

  app.delete('/api/videos/tasks', requirePermission('videos:enqueue'), (req, res) => {
    const ids = String(req.query.ids || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    if (ids.length === 0) {
      res.status(400).json({ error: '请选择要删除的视频。' });
      return;
    }
    try {
      res.json(deleteVideoTasks(ids));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '删除视频失败' });
    }
  });

  app.get('/api/runtime/tasks', (req, res) => {
    const ids = String(req.query.ids || '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    res.json(listRuntimeTasks(ids));
  });

  app.get('/api/videos/:id/download', (req, res) => {
    try {
      const relative = base64UrlDecode(req.params.id);
      const resolved = safeRelative(outputDir, path.join(outputDir, relative));
      if (!fs.existsSync(resolved)) {
        res.status(404).json({ error: '未找到视频文件' });
        return;
      }
      res.download(resolved);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '无效的视频 id' });
    }
  });

  app.get('/api/novels/:id/meta', (req, res) => {
    try {
      const lookup = String(req.params.id || '').trim();
      const targetId = normalizeSourceBookId(lookup);
      const normalizeBookId = (book: any) =>
        normalizeSourceBookId(String(book?.sourceBookId || book?.bookId || book?.id || ''));
      const matches = (book: any) => {
        const bookId = normalizeBookId(book);
        if (targetId && bookId === targetId) return true;
        return normalizeTitle(String(book?.name || book?.title || '')) === normalizeTitle(lookup);
      };
      const localBook = listLocalNovelBooks().find(matches);
      const monitorBook = localBook || listMonitorBooks({ source: 'All', date: '' }).find(matches);
      if (!monitorBook) {
        res.status(404).json({ error: '未找到小说元数据' });
        return;
      }

      const title = String(monitorBook.name || monitorBook.title || '').trim();
      const categoryText = String(monitorBook.categoryText || '').trim();
      const sourceBookId = normalizeBookId(monitorBook);
      const source = monitorBook.source;
      res.json({
        title,
        sourceBookId,
        source,
        platform: source ? platformLabelFromSource(source) : '',
        styleCategory: inferNovelStyleFromFile(String(monitorBook.file || ''), categoryText, title),
        categoryText,
        currentStatus: monitorBook.currentStatus,
        downloadStatus: monitorBook.downloadStatus,
        author: monitorBook.author,
        wordCount: monitorBook.wordCount,
        chapterCount: monitorBook.chapterCount,
      });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '请求无效' });
    }
  });

  app.get('/api/novels/:id/content', (req, res) => {
    try {
      const originalBookId = String(req.params.id || '');
      const contentSource = parseVideoContentSource(req.query.contentSource, 'rewrite');
      const normalizedBookId = normalizeSourceBookId(originalBookId);
      const matchedNovel = findLocalNovelMatch(originalBookId, normalizedBookId, undefined, {
        preferredSource: contentSource,
      });
      const fromIndex = matchedNovel?.file || resolveNovelFileByClientId_param(originalBookId);
      const originalFile = fromIndex || findNovelContentFileLegacyScan(originalBookId);

      if (!originalFile) {
        res.status(404).json({ error: '未找到小说' });
        return;
      }

      const preferred = loadPreferredNovelSource(
        originalFile,
        contentSource,
      );
      const matchedFile = preferred.file;
      const content = preferred.content;
      const title = firstMatch(content, /^《(.+?)》/m, path.basename(originalFile, path.extname(originalFile)));
      const categoryText = extractNovelCategory(content, '');
      const styleCategory = inferNovelStyleFromFile(matchedFile, categoryText, title);
      const sourceBookId = firstMatch(content, /^(?:书籍\s*ID|BookID)[:：]\s*(.+)$/m, matchedNovel?.sourceId || '');
      /** 与前端、阅读页同规则，但针对【完整正文】；避免仅 slice(5万) 时章节都在后文导致 0 章 */
      let chapterNos = extractChapterNumbersForProduction(content);
      let chapterPreprocess: {
        sectionCount: number;
        chapterNos: number[];
        plainTextLength: number;
        sidecarFile: string;
        generatedAt: string;
        /** 各节仅标题+序号，无正文，避免与 content 重复；节正文见 GET /api/novels/:id/chapters */
        sectionSummaries: Array<{ index: number; title: string; chapterNo: number | null; charCount: number }>;
      } | null = null;
      try {
        const sc = ensureNovelChaptersSidecar(matchedFile, { force: false });
        if (Array.isArray(sc.chapterNos) && sc.chapterNos.length > 0) {
          chapterNos = sc.chapterNos;
        }
        chapterPreprocess = {
          sectionCount: sc.sectionCount,
          chapterNos: sc.chapterNos,
          plainTextLength: sc.plainTextLength,
          sidecarFile: sidecarPathForNovelTxt(matchedFile),
          generatedAt: sc.generatedAt,
          sectionSummaries: sc.sections.map((s) => ({
            index: s.index,
            title: s.title,
            chapterNo: s.chapterNo,
            charCount: s.charCount,
          })),
        };
      } catch {
        /* 侧车失败时仍返回正文与 chapterNos */
      }
      const previewLimit = 50000;
      res.json({
        content: content.length > previewLimit ? content.slice(0, previewLimit) : content,
        contentTruncated: content.length > previewLimit,
        fullLength: content.length,
        chapterNos,
        file: matchedFile,
        originalFile,
        title,
        sourceBookId,
        source: matchedNovel?.source,
        platform: matchedNovel?.source ? platformLabelFromSource(matchedNovel.source) : '',
        categoryText,
        styleCategory,
        contentSource: preferred.source,
        rewriteInfo: preferred.rewriteMeta
          ? {
              templateId: preferred.rewriteMeta.templateId,
              templateName: preferred.rewriteMeta.templateName,
              createdAt: preferred.rewriteMeta.createdAt,
              updatedAt: preferred.rewriteMeta.updatedAt,
            }
          : null,
        /** 有值时表示已用与「阅读/制作」一致的规则做章节切分并落盘到 sidecarFile；sections 为各节「标题+正文」 */
        chapterPreprocess,
      });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '请求无效' });
    }
  });

  /**
   * 返回完整侧车：各节含「标题 + 正文字符串」；体量大时用 query force=1 重算
   *（与 /content 的 chapterPreprocess.sectionSummaries 同源）
   */
  app.get('/api/novels/:id/chapters', (req, res) => {
    try {
      const originalBookId = String(req.params.id || '');
      const fromIndex = resolveNovelFileByClientId_param(originalBookId);
      const originalFile = fromIndex || findNovelContentFileLegacyScan(originalBookId);
      if (!originalFile) {
        res.status(404).json({ error: '未找到小说' });
        return;
      }
      const matchedFile = loadPreferredNovelSource(originalFile).file;
      const sc = ensureNovelChaptersSidecar(matchedFile, { force: String(req.query?.force) === '1' });
      res.json(sc);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '请求无效' });
    }
  });

  /** 为小说库内全部或部分 .txt 补写/更新 .chapters.v1.json（适合番茄下载脚本跑完后批量点一次） */
  app.post('/api/novels/library/ensure-chapter-sidecars', requirePermission('novels:process'), (req, res) => {
    try {
      const body = (req.body || {}) as { force?: boolean; limit?: number };
      const r = ensureAllLibraryNovelSidecars({
        force: Boolean(body.force),
        limit: Number.isFinite(Number(body.limit)) && Number(body.limit) > 0 ? Number(body.limit) : undefined,
      });
      res.json({ ok: true, processed: r.ok, failed: r.failed, errors: r.errors });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : '批处理失败' });
    }
  });
}
