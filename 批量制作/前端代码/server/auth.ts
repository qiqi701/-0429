import crypto from 'crypto';
import type { AccountStatus, AccountType, AuthUser, RoleCode, UserAccount } from '../shared/types';
import { nowText } from './lib/time';

export const AUTH_COOKIE_NAME = 'novel_video_session';
export const AUTH_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_PRIMARY_USERNAME = 'admin';
const LEGACY_PRIMARY_PASSWORD = 'admin123456';
const LEGACY_SUBACCOUNT_PASSWORD = '123456';
const PRIMARY_BOOTSTRAP_PASSWORD_ENV = 'NOVEL_VIDEO_PRIMARY_PASSWORD';

export interface StoredUserAccount extends UserAccount {
  accountType: AccountType;
  roleCode: RoleCode;
  parentAccountId: string | null;
  status: AccountStatus;
  passwordHash: string;
  passwordSalt: string;
  passwordUpdatedAt: string;
  passwordPlaintext?: string;
}

export interface StoredAuthSession {
  id: string;
  accountId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
}

export function normalizeAccountType(value: unknown): AccountType {
  return value === 'Primary' ? 'Primary' : 'SubAccount';
}

export function normalizeRoleCode(value: unknown, accountType: AccountType): RoleCode {
  if (value === 'super_admin' || value === 'operations_manager' || value === 'editor' || value === 'reviewer' || value === 'viewer') {
    return value;
  }
  return accountType === 'Primary' ? 'super_admin' : 'editor';
}

export function normalizeAccountStatus(value: unknown, isActive: boolean): AccountStatus {
  if (value === 'Disabled') return 'Disabled';
  if (value === 'Active') return 'Active';
  return isActive ? 'Active' : 'Disabled';
}

function defaultRoleGroup(roleCode: RoleCode, accountType: AccountType): string {
  if (accountType === 'Primary') return '主账户';
  if (roleCode === 'operations_manager') return '运营';
  if (roleCode === 'reviewer') return '审核';
  if (roleCode === 'viewer') return '只读';
  return '子账号';
}

function hashPasswordWithSalt(password: string, salt: string) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function configuredPrimaryBootstrapPassword() {
  return String(process.env[PRIMARY_BOOTSTRAP_PASSWORD_ENV] || '').trim();
}

function logBootstrapPasswordNotice(message: string, password?: string) {
  console.warn(`[auth] ${message}`);
  if (password) {
    console.warn(`[auth] 临时密码：${password}`);
  }
}

function resolveBootstrapPassword(accountType: AccountType, username: string, explicitPassword?: string) {
  const provided = String(explicitPassword || '').trim();
  if (provided) return provided;

  if (accountType === 'Primary') {
    const configured = configuredPrimaryBootstrapPassword();
    if (configured) {
      console.warn(
        `[auth] 主账户 ${username} 未提供密码，已采用环境变量 ${PRIMARY_BOOTSTRAP_PASSWORD_ENV} 作为初始密码。`,
      );
      return configured;
    }
  }

  const generated = generateTemporaryPassword();
  logBootstrapPasswordNotice(
    accountType === 'Primary'
      ? `主账户 ${username} 未提供密码，已生成一次性初始密码。`
      : `子账号 ${username} 未提供密码，已生成一次性初始密码。`,
    generated,
  );
  return generated;
}

export function createPasswordRecord(password: string) {
  const passwordSalt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPasswordWithSalt(password, passwordSalt);
  return {
    passwordSalt,
    passwordHash,
    passwordUpdatedAt: nowText(),
    passwordPlaintext: password,
  };
}

export function verifyPassword(account: StoredUserAccount, password: string) {
  if (!account.passwordHash || !account.passwordSalt) return false;
  const inputHash = hashPasswordWithSalt(password, account.passwordSalt);
  const left = Buffer.from(account.passwordHash, 'hex');
  const right = Buffer.from(inputHash, 'hex');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function hashSessionToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSessionRecord(accountId: string) {
  const token = crypto.randomBytes(24).toString('base64url');
  const createdAtMs = Date.now();
  const createdAt = new Date(createdAtMs).toISOString();
  const expiresAt = new Date(createdAtMs + AUTH_SESSION_TTL_MS).toISOString();
  return {
    token,
    session: {
      id: `sess_${createdAtMs}_${crypto.randomBytes(4).toString('hex')}`,
      accountId,
      tokenHash: hashSessionToken(token),
      createdAt,
      expiresAt,
      lastSeenAt: createdAt,
    } satisfies StoredAuthSession,
  };
}

export function buildStoredUserAccount(
  input: Partial<UserAccount> & {
    id: string;
    username: string;
    nickname: string;
    accountType?: AccountType;
    roleCode?: RoleCode;
    parentAccountId?: string | null;
    password?: string;
  },
): StoredUserAccount {
  const accountType = normalizeAccountType(input.accountType);
  const roleCode = normalizeRoleCode(input.roleCode, accountType);
  const passwordRecord = createPasswordRecord(resolveBootstrapPassword(accountType, String(input.username || ''), input.password));
  const isActive = input.isActive !== false;
  const status = normalizeAccountStatus(input.status, isActive);
  return {
    id: String(input.id),
    username: String(input.username || '').trim(),
    nickname: String(input.nickname || '').trim(),
    roleGroup: String(input.roleGroup || defaultRoleGroup(roleCode, accountType)),
    roleCode,
    accountType,
    parentAccountId: accountType === 'Primary' ? null : String(input.parentAccountId || '').trim() || null,
    avatarUrl: input.avatarUrl,
    teamLeader: String(input.teamLeader || (accountType === 'Primary' ? 'system' : DEFAULT_PRIMARY_USERNAME)),
    email: String(input.email || ''),
    mobile: String(input.mobile || ''),
    lastLogin: String(input.lastLogin || '-'),
    createdAt: String(input.createdAt || nowText()),
    isActive: status === 'Active',
    status,
    ...passwordRecord,
  };
}

export function normalizeStoredUserAccount(input: Partial<StoredUserAccount> & { id?: unknown; username?: unknown; nickname?: unknown }): StoredUserAccount {
  const username = String(input.username || '').trim();
  const accountType = normalizeAccountType(input.accountType);
  const roleCode = normalizeRoleCode(input.roleCode, accountType);
  const existingPasswordHash = String(input.passwordHash || '').trim();
  const existingPasswordSalt = String(input.passwordSalt || '').trim();
  const hasPasswordRecord = existingPasswordHash.length > 0 && existingPasswordSalt.length > 0;
  const passwordRecord = hasPasswordRecord
    ? {
        passwordHash: existingPasswordHash,
        passwordSalt: existingPasswordSalt,
        passwordUpdatedAt: String(input.passwordUpdatedAt || input.createdAt || nowText()),
        passwordPlaintext:
          typeof input.passwordPlaintext === 'string' && input.passwordPlaintext.trim()
            ? input.passwordPlaintext
            : undefined,
      }
    : createPasswordRecord(resolveBootstrapPassword(accountType, username, undefined));
  const rawIsActive = input.isActive !== false;
  const status = normalizeAccountStatus(input.status, rawIsActive);
  return {
    id: String(input.id || ''),
    username,
    nickname: String(input.nickname || '').trim() || username,
    roleGroup: String(input.roleGroup || defaultRoleGroup(roleCode, accountType)),
    roleCode,
    accountType,
    parentAccountId: accountType === 'Primary' ? null : String(input.parentAccountId || '').trim() || null,
    avatarUrl: input.avatarUrl,
    teamLeader: String(input.teamLeader || (accountType === 'Primary' ? 'system' : DEFAULT_PRIMARY_USERNAME)),
    email: String(input.email || ''),
    mobile: String(input.mobile || ''),
    lastLogin: String(input.lastLogin || '-'),
    createdAt: String(input.createdAt || nowText()),
    isActive: status === 'Active',
    status,
    ...passwordRecord,
  };
}

export function ensurePrimaryAccount(accounts: StoredUserAccount[]) {
  const existing = accounts.find((item) => item.accountType === 'Primary');
  if (existing) return accounts;
  return [
    buildStoredUserAccount({
      id: '1',
      username: DEFAULT_PRIMARY_USERNAME,
      nickname: '主账户',
      accountType: 'Primary',
      roleCode: 'super_admin',
      roleGroup: '主账户',
      teamLeader: 'system',
      email: '',
      mobile: '',
      createdAt: nowText(),
      isActive: true,
      status: 'Active',
    }),
    ...accounts.map((account) => ({
      ...account,
      parentAccountId: account.accountType === 'Primary' ? null : account.parentAccountId || '1',
      teamLeader: account.accountType === 'Primary' ? 'system' : account.teamLeader || DEFAULT_PRIMARY_USERNAME,
    })),
  ];
}

export function sanitizeAuthUser(account: StoredUserAccount): AuthUser {
  return {
    id: account.id,
    username: account.username,
    nickname: account.nickname,
    roleGroup: account.roleGroup,
    roleCode: account.roleCode,
    accountType: account.accountType,
    parentAccountId: account.parentAccountId,
    email: account.email,
    mobile: account.mobile,
    lastLogin: account.lastLogin,
    createdAt: account.createdAt,
    isActive: account.isActive,
    status: account.status,
  };
}

function hasViewablePassword(account: StoredUserAccount) {
  return typeof account.passwordPlaintext === 'string' && account.passwordPlaintext.trim().length > 0;
}

export function rotateLegacyPasswordIfNeeded(account: StoredUserAccount): StoredUserAccount {
  if (!hasViewablePassword(account) && account.accountType === 'Primary' && verifyPassword(account, LEGACY_PRIMARY_PASSWORD)) {
    const nextPassword = configuredPrimaryBootstrapPassword() || generateTemporaryPassword();
    logBootstrapPasswordNotice(
      configuredPrimaryBootstrapPassword()
        ? `检测到主账户 ${account.username} 仍在使用历史默认密码，已按环境变量 ${PRIMARY_BOOTSTRAP_PASSWORD_ENV} 自动轮换。`
        : `检测到主账户 ${account.username} 仍在使用历史默认密码，已自动轮换为一次性临时密码。`,
      configuredPrimaryBootstrapPassword() ? undefined : nextPassword,
    );
    return {
      ...account,
      ...createPasswordRecord(nextPassword),
    };
  }

  if (!hasViewablePassword(account) && account.accountType === 'SubAccount' && verifyPassword(account, LEGACY_SUBACCOUNT_PASSWORD)) {
    const nextPassword = generateTemporaryPassword();
    logBootstrapPasswordNotice(
      `检测到子账号 ${account.username} 仍在使用历史默认密码，已自动轮换为一次性临时密码。`,
      nextPassword,
    );
    return {
      ...account,
      ...createPasswordRecord(nextPassword),
    };
  }

  return account;
}

export function parseCookieHeader(cookieHeader: string | undefined) {
  const result: Record<string, string> = {};
  String(cookieHeader || '')
    .split(';')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .forEach((chunk) => {
      const eqIndex = chunk.indexOf('=');
      if (eqIndex <= 0) return;
      const key = chunk.slice(0, eqIndex).trim();
      const value = chunk.slice(eqIndex + 1).trim();
      if (!key) return;
      result[key] = decodeURIComponent(value);
    });
  return result;
}

export function generateTemporaryPassword() {
  return crypto.randomBytes(12).toString('base64url');
}
