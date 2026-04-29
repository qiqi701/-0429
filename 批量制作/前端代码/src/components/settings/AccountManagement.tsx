import React from 'react';
import {
  Plus,
  Search,
  RefreshCw,
  Edit3,
  Trash2,
  Ban,
  CheckCircle2,
  KeyRound,
  Shield,
  UserRound,
  X,
  AlertCircle,
} from 'lucide-react';
import type { AuthUser, RoleCode } from '../../types';
import { api } from '../../services/api';
import { parseListTimeMs, sortByLatestTimeDesc } from '../../utils/listTimeSort';

interface AccountManagementProps {
  currentUser: AuthUser;
}

type AccountFormState = {
  id?: string;
  username: string;
  nickname: string;
  roleGroup: string;
  roleCode: RoleCode;
  email: string;
  mobile: string;
  password: string;
};

type PasswordFormState = {
  accountId: string;
  username: string;
  currentPassword: string;
  currentPasswordAvailable: boolean;
  helperMessage: string;
  nextPassword: string;
};

const ROLE_OPTIONS: Array<{ code: RoleCode; label: string }> = [
  { code: 'operations_manager', label: '运营' },
  { code: 'reviewer', label: '管理' },
  { code: 'editor', label: '视频编辑' },
  { code: 'viewer', label: '其他' },
];

function roleGroupFromCode(roleCode: RoleCode) {
  if (roleCode === 'operations_manager') return '运营';
  if (roleCode === 'reviewer') return '管理';
  if (roleCode === 'viewer') return '其他';
  if (roleCode === 'super_admin') return '主账户';
  return '视频编辑';
}

function createEmptyFormState(): AccountFormState {
  return {
    username: '',
    nickname: '',
    roleGroup: '子账号',
    roleCode: 'editor',
    email: '',
    mobile: '',
    password: '',
  };
}

function createEmptyPasswordFormState(): PasswordFormState {
  return {
    accountId: '',
    username: '',
    currentPassword: '',
    currentPasswordAvailable: false,
    helperMessage: '',
    nextPassword: '',
  };
}

export default function AccountManagement({ currentUser }: AccountManagementProps) {
  const [accounts, setAccounts] = React.useState<AuthUser[]>([]);
  const [searchTerm, setSearchTerm] = React.useState('');
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const selectAllRef = React.useRef<HTMLInputElement | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [passwordNotice, setPasswordNotice] = React.useState<{ label: string; password: string; note?: string } | null>(null);
  const [isModalOpen, setIsModalOpen] = React.useState(false);
  const [formState, setFormState] = React.useState<AccountFormState>(createEmptyFormState());
  const [isSaving, setIsSaving] = React.useState(false);
  const [isPasswordModalOpen, setIsPasswordModalOpen] = React.useState(false);
  const [passwordForm, setPasswordForm] = React.useState<PasswordFormState>(createEmptyPasswordFormState());
  const [isPasswordLoading, setIsPasswordLoading] = React.useState(false);
  const [isPasswordSaving, setIsPasswordSaving] = React.useState(false);

  const loadAccounts = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await api.getAccounts();
      setAccounts(data);
      setError(null);
    } catch (err) {
      setAccounts([]);
      setError(err instanceof Error ? err.message : '账号读取失败');
    } finally {
      setIsLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const filteredAccounts = React.useMemo(() => {
    const list = accounts.filter((account) => {
      const keyword = searchTerm.trim().toLowerCase();
      if (!keyword) return true;
      return (
        account.username.toLowerCase().includes(keyword) ||
        account.nickname.toLowerCase().includes(keyword) ||
        roleGroupFromCode(account.roleCode).toLowerCase().includes(keyword)
      );
    });
    return sortByLatestTimeDesc(list, (account: AuthUser) =>
      Math.max(parseListTimeMs(account.createdAt), parseListTimeMs(account.lastLogin)),
    );
  }, [accounts, searchTerm]);

  React.useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => accounts.some((account) => account.id === id)));
  }, [accounts]);

  const filteredAccountIds = React.useMemo(
    () => filteredAccounts.map((account) => account.id),
    [filteredAccounts],
  );
  const selectedAccounts = React.useMemo(
    () => accounts.filter((account) => selectedIds.includes(account.id)),
    [accounts, selectedIds],
  );
  const selectedAccount = React.useMemo(
    () => selectedAccounts.length === 1 ? selectedAccounts[0] : null,
    [selectedAccounts],
  );
  const accountNameById = React.useMemo(
    () => new Map(accounts.map((account) => [account.id, account.username])),
    [accounts],
  );
  const selectedCount = selectedIds.length;
  const allVisibleSelected =
    filteredAccountIds.length > 0 && filteredAccountIds.every((id) => selectedIds.includes(id));
  const someVisibleSelected = filteredAccountIds.some((id) => selectedIds.includes(id));

  React.useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected && !allVisibleSelected;
    }
  }, [someVisibleSelected, allVisibleSelected]);

  const canManageSelectedAccount = selectedAccount != null;
  const canManageSelectedSubAccount =
    selectedAccount != null && selectedAccount.accountType !== 'Primary';
  const roleOptionsForForm = formState.id && formState.roleCode === 'super_admin'
    ? [{ code: 'super_admin' as RoleCode, label: '主账户' }, ...ROLE_OPTIONS]
    : ROLE_OPTIONS;

  const openCreateModal = () => {
    setFormState(createEmptyFormState());
    setPasswordForm(createEmptyPasswordFormState());
    setError(null);
    setIsModalOpen(true);
  };

  const toggleAccountSelection = (accountId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      if (checked) {
        if (prev.includes(accountId)) return prev;
        return [...prev, accountId];
      }
      return prev.filter((id) => id !== accountId);
    });
  };

  const toggleVisibleSelection = (checked: boolean) => {
    setSelectedIds((prev) => {
      if (checked) {
        return Array.from(new Set([...prev, ...filteredAccountIds]));
      }
      const visibleSet = new Set(filteredAccountIds);
      return prev.filter((id) => !visibleSet.has(id));
    });
  };

  const openEditModal = (account: AuthUser) => {
    setFormState({
      id: account.id,
      username: account.username,
      nickname: account.nickname,
      roleGroup: account.roleGroup,
      roleCode: account.roleCode,
      email: account.email || '',
      mobile: account.mobile || '',
      password: '',
    });
    setPasswordForm({
      accountId: account.id,
      username: account.username,
      currentPassword: '',
      currentPasswordAvailable: false,
      helperMessage: '点击下方按钮可查看当前密码，也可以直接设置新密码。',
      nextPassword: '',
    });
    setError(null);
    setIsModalOpen(true);
  };

  const loadPasswordIntoEditForm = async (accountId: string, username: string) => {
    setIsPasswordLoading(true);
    setError(null);
    try {
      const result = await api.getAccountPassword(accountId);
      setPasswordForm((prev) => ({
        ...prev,
        accountId,
        username,
        currentPassword: result.password || '',
        currentPasswordAvailable: result.available,
        helperMessage: result.available
          ? '当前密码已读取，可直接查看，也可以在下方改成新密码。'
          : (result.message || '当前密码暂不可查看，请直接设置新密码。'),
      }));
    } catch (err) {
      setPasswordForm((prev) => ({
        ...prev,
        accountId,
        username,
        currentPassword: '',
        currentPasswordAvailable: false,
        helperMessage: err instanceof Error ? err.message : '当前密码读取失败，请直接设置新密码。',
      }));
    } finally {
      setIsPasswordLoading(false);
    }
  };

  const openPasswordModal = async (account: AuthUser) => {
    setError(null);
    setNotice(null);
    setPasswordNotice(null);
    setPasswordForm({
      accountId: account.id,
      username: account.username,
      currentPassword: '',
      currentPasswordAvailable: false,
      helperMessage: '正在读取当前密码...',
      nextPassword: '',
    });
    setIsPasswordModalOpen(true);
    setIsPasswordLoading(true);
    try {
      const result = await api.getAccountPassword(account.id);
      setPasswordForm((prev) => ({
        ...prev,
        currentPassword: result.password || '',
        currentPasswordAvailable: result.available,
        helperMessage: result.available
          ? '当前密码可直接查看，也可以在下方改成新密码。'
          : (result.message || '当前密码暂不可查看，请直接设置新密码。'),
      }));
    } catch (err) {
      setPasswordForm((prev) => ({
        ...prev,
        helperMessage: err instanceof Error ? err.message : '当前密码读取失败，请直接设置新密码。',
      }));
    } finally {
      setIsPasswordLoading(false);
    }
  };

  const handleSave = async () => {
    if (!formState.username.trim() || !formState.nickname.trim()) {
      setError('请填写用户名和昵称。');
      return;
    }
    setIsSaving(true);
    setError(null);
    setNotice(null);
    setPasswordNotice(null);
    try {
      if (formState.id) {
        await api.updateAccount(formState.id, {
          username: formState.username.trim(),
          nickname: formState.nickname.trim(),
          roleCode: formState.roleCode,
          roleGroup: roleGroupFromCode(formState.roleCode),
          email: formState.email.trim(),
          mobile: formState.mobile.trim(),
        });
        setNotice(`已更新账号「${formState.nickname || formState.username}」。`);
      } else {
        const result = await api.createAccount({
          id: `${Date.now()}`,
          username: formState.username.trim(),
          nickname: formState.nickname.trim(),
          roleCode: formState.roleCode,
          roleGroup: roleGroupFromCode(formState.roleCode),
          teamLeader: currentUser.username,
          email: formState.email.trim(),
          mobile: formState.mobile.trim(),
          lastLogin: '-',
          isActive: true,
          accountType: 'SubAccount',
          parentAccountId: currentUser.id,
          password: formState.password.trim(),
        });
        setNotice(`已创建子账号「${result.account.nickname}」。`);
        setPasswordNotice({ label: result.account.username, password: result.initialPassword });
      }
      setIsModalOpen(false);
      setFormState(createEmptyFormState());
      setPasswordForm(createEmptyPasswordFormState());
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '账号保存失败');
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetPassword = async () => {
    if (!selectedAccount || !canManageSelectedSubAccount) return;
    if (!window.confirm(`确定要重置账号「${selectedAccount.username}」的密码吗？`)) {
      return;
    }
    setError(null);
    setNotice(null);
    try {
      const result = await api.resetAccountPassword(selectedAccount.id);
      setPasswordNotice({ label: result.account.username, password: result.temporaryPassword, note: '已重置为新密码' });
      setNotice(`已重置账号「${result.account.nickname}」的密码。`);
      if (formState.id === result.account.id) {
        setPasswordForm((prev) => ({
          ...prev,
          accountId: result.account.id,
          username: result.account.username,
          currentPassword: result.temporaryPassword,
          currentPasswordAvailable: true,
          helperMessage: '当前密码已重置为新密码。',
          nextPassword: '',
        }));
      }
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '密码重置失败');
    }
  };

  const handleViewPassword = async () => {
    if (!selectedAccount) return;
    setError(null);
    setNotice(null);
    try {
      const result = await api.getAccountPassword(selectedAccount.id);
      if (result.available && result.password) {
        setPasswordNotice({
          label: result.account.username,
          password: result.password,
          note: result.account.accountType === 'Primary' ? '主账户当前密码' : '子账号当前密码',
        });
        return;
      }
      setNotice(result.message || '当前密码暂不可查看，请先修改一次密码。');
    } catch (err) {
      setError(err instanceof Error ? err.message : '密码读取失败');
    }
  };

  const handleSavePassword = async () => {
    if (!passwordForm.accountId || !passwordForm.nextPassword.trim()) {
      setError('请先输入新的密码。');
      return;
    }
    setIsPasswordSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.updateAccountPassword(passwordForm.accountId, passwordForm.nextPassword.trim());
      setPasswordNotice({
        label: result.account.username,
        password: result.password,
        note: '已修改为新密码',
      });
      setNotice(`已修改账号「${result.account.nickname}」的密码。`);
      setIsPasswordModalOpen(false);
      setPasswordForm(createEmptyPasswordFormState());
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '密码修改失败');
    } finally {
      setIsPasswordSaving(false);
    }
  };

  const handleEditModalSavePassword = async () => {
    if (!formState.id || !passwordForm.nextPassword.trim()) {
      setError('请先输入新的密码。');
      return;
    }
    setIsPasswordSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.updateAccountPassword(formState.id, passwordForm.nextPassword.trim());
      setPasswordForm((prev) => ({
        ...prev,
        accountId: result.account.id,
        username: result.account.username,
        currentPassword: result.password,
        currentPasswordAvailable: true,
        helperMessage: '当前密码已更新为最新密码。',
        nextPassword: '',
      }));
      setPasswordNotice({
        label: result.account.username,
        password: result.password,
        note: '已在编辑弹窗内修改为新密码',
      });
      setNotice(`已修改账号「${result.account.nickname}」的密码。`);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '密码修改失败');
    } finally {
      setIsPasswordSaving(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!selectedAccount || !canManageSelectedSubAccount) return;
    const actionText = selectedAccount.status === 'Active' ? '停用' : '启用';
    if (!window.confirm(`确定要${actionText}账号「${selectedAccount.username}」吗？`)) {
      return;
    }
    setError(null);
    setNotice(null);
    try {
      const result = await api.toggleAccountStatus(selectedAccount.id);
      setNotice(`账号「${result.nickname}」已${result.status === 'Active' ? '启用' : '停用'}。`);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '账号状态更新失败');
    }
  };

  const handleDeleteAccount = async (account: AuthUser) => {
    if (account.accountType === 'Primary') return;
    if (!window.confirm(`确定要删除账号「${account.username}」吗？此操作不可撤销。`)) {
      return;
    }
    setError(null);
    setNotice(null);
    setPasswordNotice(null);
    try {
      await api.deleteAccounts([account.id]);
      setSelectedIds((prev) => prev.filter((id) => id !== account.id));
      setNotice(`账号「${account.nickname}」已删除。`);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof Error ? err.message : '账号删除失败');
    }
  };

  return (
    <div className="flex flex-col gap-4 animate-in fade-in duration-300">
      <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full bg-blue-50 px-3 py-1 text-[11px] font-bold text-blue-600">
              <Shield size={14} />
              主账户管理中
            </div>
            <div>
              <h2 className="text-xl font-black text-slate-900">账号管理</h2>
              <p className="text-sm text-slate-500">
                当前主账户：{currentUser.username}。可以在这里创建子账号、查看或修改主账号/子账号密码，以及停用或启用子账号。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 transition hover:border-slate-300 hover:bg-slate-50"
              onClick={() => void loadAccounts()}
            >
              <RefreshCw size={15} />
              刷新
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white transition hover:bg-slate-800"
            >
              <Plus size={15} />
              创建子账号
            </button>
            <button
              type="button"
              disabled={!selectedAccount}
              onClick={() => selectedAccount && openEditModal(selectedAccount)}
              className="inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-600 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Edit3 size={15} />
              编辑
            </button>
            <button
              type="button"
              disabled={!canManageSelectedAccount}
              onClick={() => void handleViewPassword()}
              className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-700 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <KeyRound size={15} />
              查看密码
            </button>
            <button
              type="button"
              disabled={!canManageSelectedAccount}
              onClick={() => selectedAccount && void openPasswordModal(selectedAccount)}
              className="inline-flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-bold text-sky-700 transition hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <KeyRound size={15} />
              修改密码
            </button>
            <button
              type="button"
              disabled={!canManageSelectedSubAccount}
              onClick={() => void handleResetPassword()}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-700 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <KeyRound size={15} />
              重置密码
            </button>
            <button
              type="button"
              disabled={!canManageSelectedSubAccount}
              onClick={() => void handleToggleStatus()}
              className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-600 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {selectedAccount?.status === 'Active' ? <Ban size={15} /> : <CheckCircle2 size={15} />}
              {selectedAccount?.status === 'Active' ? '停用账号' : '启用账号'}
            </button>
          </div>
        </div>
      </div>

      {(error || notice || passwordNotice) && (
        <div className="space-y-3">
          {error && (
            <div className="flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              <AlertCircle size={18} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700">
              {notice}
            </div>
          )}
          {passwordNotice && (
            <div className="rounded-2xl border border-blue-200 bg-blue-50 px-4 py-4">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-500">账号凭证</p>
              <p className="mt-2 text-sm text-slate-700">账号：{passwordNotice.label}</p>
              {passwordNotice.note && <p className="mt-1 text-xs text-slate-500">{passwordNotice.note}</p>}
              <p className="mt-1 text-sm font-bold text-slate-900">密码：{passwordNotice.password}</p>
            </div>
          )}
        </div>
      )}

      <div className="rounded-3xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative max-w-sm flex-1">
            <input
              type="text"
              placeholder="按用户名 / 昵称 / 角色搜索"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              className="w-full rounded-2xl border border-slate-200 bg-slate-50 py-2 pl-4 pr-10 text-sm text-slate-700 outline-none transition focus:border-blue-300 focus:bg-white"
            />
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
          </div>
          <div className="text-xs font-medium text-slate-400">
            共 {filteredAccounts.length} 个账号
            {selectedCount > 0 ? `，已勾选 ${selectedCount} 个` : ''}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1080px] text-left">
            <thead className="bg-slate-50">
              <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500">
                <th className="w-14 px-4 py-3">
                  <input
                    type="checkbox"
                    ref={selectAllRef}
                    checked={allVisibleSelected}
                    onChange={(event) => toggleVisibleSelection(event.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-400"
                    aria-label="全选当前列表账号"
                  />
                </th>
                <th className="px-5 py-3">账号</th>
                <th className="px-4 py-3">类型</th>
                <th className="px-4 py-3">角色</th>
                <th className="px-4 py-3">主账户</th>
                <th className="px-4 py-3">邮箱</th>
                <th className="px-4 py-3">手机号</th>
                <th className="px-4 py-3">最后登录</th>
                <th className="px-4 py-3">创建时间</th>
                <th className="px-5 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredAccounts.map((account) => {
                const isSelected = selectedIds.includes(account.id);
                return (
                  <tr
                    key={account.id}
                    className={`cursor-pointer transition ${isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'}`}
                  >
                    <td className="px-4 py-4">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(event) => toggleAccountSelection(account.id, event.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-400"
                        aria-label={`选择账号 ${account.username}`}
                      />
                    </td>
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
                          <UserRound size={18} />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-slate-800">{account.nickname}</p>
                          <p className="text-xs font-mono text-slate-400">{account.username}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-4 text-xs font-bold text-slate-600">
                      {account.accountType === 'Primary' ? '主账户' : '子账号'}
                    </td>
                    <td className="px-4 py-4">
                      <span className="inline-flex rounded-full border border-blue-100 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-600">
                        {roleGroupFromCode(account.roleCode)}
                      </span>
                    </td>
                    <td className="px-4 py-4 text-xs text-slate-500">
                      {account.accountType === 'Primary'
                        ? 'system'
                        : accountNameById.get(account.parentAccountId || '') || currentUser.username}
                    </td>
                    <td className="px-4 py-4 text-xs text-slate-500">{account.email || '-'}</td>
                    <td className="px-4 py-4 text-xs text-slate-500">{account.mobile || '-'}</td>
                    <td className="px-4 py-4 text-xs font-mono text-slate-500">{account.lastLogin}</td>
                    <td className="px-4 py-4 text-xs font-mono text-slate-500">{account.createdAt}</td>
                    <td className="px-5 py-4">
                      <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            openEditModal(account);
                          }}
                          className="inline-flex items-center gap-1 rounded-xl border border-blue-200 bg-blue-50 px-3 py-1.5 text-[11px] font-bold text-blue-600 transition hover:bg-blue-100"
                        >
                          <Edit3 size={13} />
                          编辑
                        </button>
                        <button
                          type="button"
                          disabled={account.accountType === 'Primary'}
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleDeleteAccount(account);
                          }}
                          className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] font-bold text-rose-600 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Trash2 size={13} />
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}

              {isLoading && (
                <tr>
                  <td colSpan={10} className="px-5 py-10 text-center text-sm text-slate-400">
                    正在读取账号数据...
                  </td>
                </tr>
              )}

              {!isLoading && filteredAccounts.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-5 py-10 text-center text-sm text-slate-400">
                    当前没有匹配的账号
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/45 px-4">
          <div className="w-full max-w-xl rounded-[28px] border border-slate-200 bg-white shadow-[0_30px_90px_rgba(15,23,42,0.22)]">
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-5">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-blue-500">
                  {formState.id ? '编辑账号' : '创建子账号'}
                </p>
                <h3 className="mt-1 text-lg font-black text-slate-900">
                  {formState.id ? '更新账号信息' : '开通新的子账号'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false);
                  setPasswordForm(createEmptyPasswordFormState());
                }}
                className="rounded-xl border border-slate-200 p-2 text-slate-400 transition hover:bg-slate-50 hover:text-slate-600"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid gap-4 px-6 py-5 sm:grid-cols-2">
              <label className="space-y-2">
                <span className="text-xs font-bold text-slate-500">用户名</span>
                <input
                  value={formState.username}
                  onChange={(event) => setFormState((prev) => ({ ...prev, username: event.target.value }))}
                  className="w-full rounded-2xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-300"
                  placeholder="例如 zhangsan"
                />
              </label>
              <label className="space-y-2">
                <span className="text-xs font-bold text-slate-500">昵称</span>
                <input
                  value={formState.nickname}
                  onChange={(event) => setFormState((prev) => ({ ...prev, nickname: event.target.value }))}
                  className="w-full rounded-2xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-300"
                  placeholder="例如 张三"
                />
              </label>
              <label className="space-y-2">
                <span className="text-xs font-bold text-slate-500">角色</span>
                <select
                  value={formState.roleCode}
                  onChange={(event) => {
                    const roleCode = event.target.value as RoleCode;
                    setFormState((prev) => ({ ...prev, roleCode, roleGroup: roleGroupFromCode(roleCode) }));
                  }}
                  className="w-full rounded-2xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-300"
                >
                  {roleOptionsForForm.map((role) => (
                    <option key={role.code} value={role.code}>
                      {role.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-2">
                <span className="text-xs font-bold text-slate-500">邮箱</span>
                <input
                  value={formState.email}
                  onChange={(event) => setFormState((prev) => ({ ...prev, email: event.target.value }))}
                  className="w-full rounded-2xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-300"
                  placeholder="可选"
                />
              </label>
              <label className="space-y-2">
                <span className="text-xs font-bold text-slate-500">手机号</span>
                <input
                  value={formState.mobile}
                  onChange={(event) => setFormState((prev) => ({ ...prev, mobile: event.target.value }))}
                  className="w-full rounded-2xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-300"
                  placeholder="可选"
                />
              </label>
              {!formState.id && (
                <label className="space-y-2">
                  <span className="text-xs font-bold text-slate-500">初始密码</span>
                  <input
                    value={formState.password}
                    onChange={(event) => setFormState((prev) => ({ ...prev, password: event.target.value }))}
                    className="w-full rounded-2xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-300"
                    placeholder="留空则自动生成"
                  />
                </label>
              )}
              {formState.id && (
                <div className="space-y-4 rounded-3xl border border-slate-200 bg-slate-50 px-4 py-4 sm:col-span-2">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <p className="text-xs font-bold uppercase tracking-[0.16em] text-sky-500">密码管理</p>
                      <h4 className="mt-1 text-sm font-bold text-slate-900">在编辑弹窗内查看或修改当前账号密码</h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadPasswordIntoEditForm(formState.id!, formState.username)}
                      disabled={isPasswordLoading}
                      className="inline-flex items-center justify-center gap-2 rounded-2xl border border-sky-200 bg-white px-4 py-2 text-xs font-bold text-sky-700 transition hover:bg-sky-50 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <KeyRound size={14} />
                      {isPasswordLoading ? '读取中...' : '查看当前密码'}
                    </button>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
                    <p className="text-xs font-bold text-slate-500">当前密码</p>
                    {isPasswordLoading ? (
                      <p className="mt-2 text-sm text-slate-500">正在读取...</p>
                    ) : passwordForm.currentPasswordAvailable ? (
                      <p className="mt-2 text-sm font-bold text-slate-900">{passwordForm.currentPassword}</p>
                    ) : (
                      <p className="mt-2 text-sm text-slate-500">{passwordForm.helperMessage || '当前密码暂不可查看。'}</p>
                    )}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                    <label className="space-y-2">
                      <span className="text-xs font-bold text-slate-500">新密码</span>
                      <input
                        type="text"
                        value={passwordForm.nextPassword}
                        onChange={(event) => setPasswordForm((prev) => ({ ...prev, nextPassword: event.target.value }))}
                        className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-sky-300"
                        placeholder="输入后可直接保存新密码"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={isPasswordSaving}
                      onClick={() => void handleEditModalSavePassword()}
                      className="inline-flex items-center justify-center gap-2 rounded-2xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <KeyRound size={14} />
                      {isPasswordSaving ? '保存中...' : '保存新密码'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-slate-100 px-6 py-5">
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false);
                  setPasswordForm(createEmptyPasswordFormState());
                }}
                className="rounded-2xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-500 transition hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleSave()}
                className="rounded-2xl bg-slate-900 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSaving ? '保存中...' : formState.id ? '保存修改' : '创建账号'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isPasswordModalOpen && (
        <div className="fixed inset-0 z-[81] flex items-center justify-center bg-slate-950/45 px-4">
          <div className="w-full max-w-lg rounded-[28px] border border-slate-200 bg-white shadow-[0_30px_90px_rgba(15,23,42,0.22)]">
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-5">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-sky-500">修改密码</p>
                <h3 className="mt-1 text-lg font-black text-slate-900">{passwordForm.username || '账号'} 的密码</h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsPasswordModalOpen(false);
                  setPasswordForm(createEmptyPasswordFormState());
                }}
                className="rounded-xl border border-slate-200 p-2 text-slate-400 transition hover:bg-slate-50 hover:text-slate-600"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-4 px-6 py-5">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                <p className="text-xs font-bold text-slate-500">当前密码</p>
                {isPasswordLoading ? (
                  <p className="mt-2 text-sm text-slate-500">正在读取...</p>
                ) : passwordForm.currentPasswordAvailable ? (
                  <p className="mt-2 text-sm font-bold text-slate-900">{passwordForm.currentPassword}</p>
                ) : (
                  <p className="mt-2 text-sm text-slate-500">{passwordForm.helperMessage || '当前密码暂不可查看。'}</p>
                )}
              </div>

              <label className="space-y-2">
                <span className="text-xs font-bold text-slate-500">新密码</span>
                <input
                  type="text"
                  value={passwordForm.nextPassword}
                  onChange={(event) => setPasswordForm((prev) => ({ ...prev, nextPassword: event.target.value }))}
                  className="w-full rounded-2xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-sky-300"
                  placeholder="请输入新的密码"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-slate-100 px-6 py-5">
              <button
                type="button"
                onClick={() => {
                  setIsPasswordModalOpen(false);
                  setPasswordForm(createEmptyPasswordFormState());
                }}
                className="rounded-2xl border border-slate-200 px-4 py-2.5 text-sm font-bold text-slate-500 transition hover:bg-slate-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isPasswordSaving}
                onClick={() => void handleSavePassword()}
                className="rounded-2xl bg-slate-900 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isPasswordSaving ? '保存中...' : '保存新密码'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
