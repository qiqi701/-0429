/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import Sidebar from './components/layout/Sidebar';
import LoginScreen from './components/auth/LoginScreen';
import DashboardOverview from './components/dashboard/DashboardOverview';
import BookLibrary from './components/books/BookLibrary';
import NovelDetailPage from './components/books/NovelDetailPage';
import VideoProducer from './components/production/VideoProducer';
import TaskList from './components/tasks/TaskList';
import MaterialHub from './components/materials/MaterialHub';
import TomatoNovelLibrary from './components/tomato/TomatoNovelLibrary';
import AITemplates from './components/ai/AITemplates';
import AccountManagement from './components/settings/AccountManagement';
import DistributionRecords from './components/distribution/DistributionRecords';
import { getProducerStorageKey } from './components/production/producerSessionStorage';
import { api } from './services/api';
import { saveNovelContentCache } from './utils/novelContentCache';
import { extractChapterNumbersForProduction } from './utils/novelChapters';
import type { AuthUser } from './types';
import { MATERIAL_VIEW_LABELS, normalizeLegacyMaterialLibraryLabel } from '../shared/materialLibrary';
import { X, Maximize2, LogOut, UserRound, LockKeyhole } from 'lucide-react';

interface TabItem {
  id: string;
  label: string;
  /** 仅 `production#*`：首屏空白或从克隆 JSON 恢复 */
  producerSessionMode?: 'default' | 'blank';
}

const TAB_LABELS: Record<string, string> = {
  'dashboard': '控制台',
  'production': '制作视频',
  'tasks': '视频库',
  'books': '小说库',
  ...MATERIAL_VIEW_LABELS,
  'tomato-novels': '小说监控',
  'ai-templates': 'AI 模板',
  'settings-accounts': '账号管理',
  'distribution-records': '分发记录',
  'novel-detail': '小说细节',
};

function getTabLabel(tabId: string, fallback?: string) {
  return TAB_LABELS[tabId] || normalizeLegacyMaterialLibraryLabel(fallback || tabId);
}

type ApiBannerState =
  | { kind: 'checking' }
  | { kind: 'offline'; message: string }
  | { kind: 'degraded' }
  | { kind: 'ok' };

export default function App() {
  const [activeTab, setActiveTab] = React.useState('dashboard');
  const [openTabs, setOpenTabs] = React.useState<TabItem[]>([
    { id: 'dashboard', label: '控制台' }
  ]);
  const [productionData, setProductionData] = React.useState<
    {
      bookName: string;
      bookId: string;
      platform: string;
      fromLibrary: boolean;
      styleCategory?: string;
      rawCategoryText?: string;
      /** 从小说库详情等入口带入，制作页自动勾选同序章节 */
      selectedChapterNos?: number[];
    } | undefined
  >();
  const [novelDetail, setNovelDetail] = React.useState<{ bookId: string; title: string } | null>(null);
  const [apiBanner, setApiBanner] = React.useState<ApiBannerState>({ kind: 'checking' });
  const [authUser, setAuthUser] = React.useState<AuthUser | null>(null);
  const [isAuthLoading, setIsAuthLoading] = React.useState(true);
  const [authError, setAuthError] = React.useState<string | null>(null);
  const [isProfileModalOpen, setIsProfileModalOpen] = React.useState(false);
  const [profileNickname, setProfileNickname] = React.useState('');
  const [profileCurrentPassword, setProfileCurrentPassword] = React.useState('');
  const [profileNewPassword, setProfileNewPassword] = React.useState('');
  const [profileConfirmPassword, setProfileConfirmPassword] = React.useState('');
  const [profileMessage, setProfileMessage] = React.useState<string | null>(null);
  const [profileError, setProfileError] = React.useState<string | null>(null);
  const [isProfileSaving, setIsProfileSaving] = React.useState(false);
  const appBuildIdRef = React.useRef<string | null>(null);

  const refreshApiHealth = React.useCallback(async (options?: { force?: boolean }) => {
    try {
      const health = await api.health(options);
      setApiBanner(health.ok ? { kind: 'ok' } : { kind: 'degraded' });
    } catch (err) {
      setApiBanner({
        kind: 'offline',
        message: err instanceof Error ? err.message : '无法连接本地 API',
      });
    }
  }, []);

  React.useEffect(() => {
    void refreshApiHealth();
    const t = window.setInterval(() => void refreshApiHealth(), 30_000);
    return () => window.clearInterval(t);
  }, [refreshApiHealth]);

  const checkAppBuild = React.useCallback(async () => {
    try {
      const { buildId } = await api.getAppBuild();
      if (!buildId) return;
      if (appBuildIdRef.current && appBuildIdRef.current !== buildId) {
        window.location.reload();
        return;
      }
      appBuildIdRef.current = buildId;
    } catch {
      /* 离线或首次构建未就绪时忽略 */
    }
  }, []);

  React.useEffect(() => {
    void checkAppBuild();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkAppBuild();
      }
    };
    const onFocus = () => {
      void checkAppBuild();
    };
    const t = window.setInterval(() => void checkAppBuild(), 30_000);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [checkAppBuild]);

  const loadCurrentUser = React.useCallback(async () => {
    try {
      const result = await api.getCurrentUser();
      setAuthUser(result.user);
      setAuthError(null);
    } catch (err) {
      setAuthUser(null);
      const message = err instanceof Error ? err.message : '登录状态已失效';
      if (!message.includes('请先登录') && !message.includes('未登录')) {
        setAuthError(message);
      } else {
        setAuthError(null);
      }
    } finally {
      setIsAuthLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadCurrentUser();
  }, [loadCurrentUser]);

  React.useEffect(() => {
    const onUnauthorized = () => {
      setAuthUser(null);
      setAuthError('登录状态已失效，请重新登录。');
    };
    window.addEventListener('auth:unauthorized', onUnauthorized as EventListener);
    return () => window.removeEventListener('auth:unauthorized', onUnauthorized as EventListener);
  }, []);

  const handleLogin = React.useCallback(async (payload: { username: string; password: string }) => {
    setAuthError(null);
    setIsAuthLoading(true);
    try {
      const result = await api.login(payload);
      setAuthUser(result.user);
      setAuthError(null);
      setActiveTab('dashboard');
      setOpenTabs([{ id: 'dashboard', label: '控制台' }]);
    } catch (err) {
      setAuthUser(null);
      setAuthError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setIsAuthLoading(false);
    }
  }, []);

  const handleLogout = React.useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* ignore logout failure */
    }
    setAuthUser(null);
    setAuthError(null);
    setActiveTab('dashboard');
    setOpenTabs([{ id: 'dashboard', label: '控制台' }]);
  }, []);

  const openProfileModal = React.useCallback(() => {
    if (!authUser) return;
    setProfileNickname(authUser.nickname || authUser.username);
    setProfileCurrentPassword('');
    setProfileNewPassword('');
    setProfileConfirmPassword('');
    setProfileMessage(null);
    setProfileError(null);
    setIsProfileModalOpen(true);
  }, [authUser]);

  const handleSaveProfile = React.useCallback(async () => {
    if (!authUser) return;
    const nickname = profileNickname.trim();
    const wantsNameChange = nickname !== (authUser.nickname || authUser.username);
    const wantsPasswordChange = Boolean(
      profileNewPassword.trim() || profileCurrentPassword.trim() || profileConfirmPassword.trim(),
    );
    setProfileError(null);
    setProfileMessage(null);
    if (!nickname) {
      setProfileError('名字不能为空。');
      return;
    }
    if (!wantsNameChange && !wantsPasswordChange) {
      setProfileMessage('没有需要保存的修改。');
      return;
    }
    if (wantsPasswordChange) {
      if (!profileCurrentPassword.trim()) {
        setProfileError('请先输入当前密码。');
        return;
      }
      if (profileNewPassword.trim().length < 6) {
        setProfileError('新密码至少需要 6 位。');
        return;
      }
      if (profileNewPassword.trim() !== profileConfirmPassword.trim()) {
        setProfileError('两次输入的新密码不一致。');
        return;
      }
    }
    setIsProfileSaving(true);
    try {
      const result = await api.updateCurrentProfile({
        ...(wantsNameChange ? { nickname } : {}),
        ...(wantsPasswordChange
          ? {
              currentPassword: profileCurrentPassword.trim(),
              newPassword: profileNewPassword.trim(),
            }
          : {}),
      });
      setAuthUser(result.user);
      setProfileCurrentPassword('');
      setProfileNewPassword('');
      setProfileConfirmPassword('');
      setProfileMessage(wantsPasswordChange ? '已保存。密码已更新，其他设备上的旧登录会失效。' : '名字已更新。');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setIsProfileSaving(false);
    }
  }, [authUser, profileConfirmPassword, profileCurrentPassword, profileNewPassword, profileNickname]);

  /** 与 TAB_LABELS 同步（侧栏重命名后，避免顶部标签仍显示旧文案） */
  React.useEffect(() => {
    setOpenTabs((prev) => prev.map((tab) => ({ ...tab, label: getTabLabel(tab.id, tab.label) })));
  }, []);

  const prewarmNovelContent = React.useCallback((data: {
    bookName: string;
    bookId: string;
    platform: string;
  }) => {
    const candidateKeys = [data.bookId, data.bookName].map((value) => String(value || '').trim()).filter(Boolean);
    if (candidateKeys.length === 0) return;
    const run = async () => {
      for (const key of candidateKeys) {
        try {
          const result = await api.getNovelContent(key);
          const n = (result as { chapterNos?: number[] }).chapterNos;
          saveNovelContentCache(
            {
              ...result,
              chapterNos: Array.isArray(n) && n.length > 0 ? n : extractChapterNumbersForProduction(result.content),
            },
            data.bookId || data.bookName,
          );
          return;
        } catch {
          /* try next key */
        }
      }
    };
    void run();
  }, []);

  const handleGoToProduce = (data: {
    bookName: string;
    bookId: string;
    platform: string;
    styleCategory?: string;
    rawCategoryText?: string;
    selectedChapterNos?: number[];
  }) => {
    prewarmNovelContent(data);
    setProductionData({ ...data, fromLibrary: true });
    handleSetActiveTab('production');
  };

  const openNewProducerBlank = React.useCallback(() => {
    const newId = `production#b${Date.now()}`;
    setOpenTabs((prev) => {
      if (prev.some((t) => t.id === newId)) return prev;
      return [...prev, { id: newId, label: '视频·新', producerSessionMode: 'blank' }];
    });
    setActiveTab(newId);
  }, []);

  const openClonedProducer = React.useCallback((savedJson: string) => {
    const newId = `production#c${Date.now()}`;
    try {
      localStorage.setItem(getProducerStorageKey(newId), savedJson);
    } catch {
      /* quota */
    }
    setOpenTabs((prev) => {
      if (prev.some((t) => t.id === newId)) return prev;
      return [...prev, { id: newId, label: '视频·复制', producerSessionMode: 'default' }];
    });
    setActiveTab(newId);
  }, []);

  const handleViewNovelDetail = (bookId: string, title: string) => {
    setNovelDetail({ bookId, title });
    handleSetActiveTab('novel-detail');
  };

  const canManageAccounts = authUser?.accountType === 'Primary' && authUser.roleCode === 'super_admin';

  // Handle setting active tab and managing open tabs
  const handleSetActiveTab = (tabId: string) => {
    setActiveTab(tabId);

    setOpenTabs(prev => {
      const normalizedTabs = prev.map(tab => ({ ...tab, label: getTabLabel(tab.id, tab.label) }));
      if (normalizedTabs.find(t => t.id === tabId)) return normalizedTabs;
      return [...normalizedTabs, { id: tabId, label: getTabLabel(tabId) }];
    });
  };

  const closeTab = (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    if (openTabs.length === 1) return;
    
    if (tabId.startsWith('production#')) {
      try {
        localStorage.removeItem(getProducerStorageKey(tabId));
      } catch {
        /* ignore */
      }
    }
    const newTabs = openTabs.filter(t => t.id !== tabId);
    setOpenTabs(newTabs);
    
    if (activeTab === tabId) {
      setActiveTab(newTabs[newTabs.length - 1].id);
    }
  };

  React.useEffect(() => {
    if (!canManageAccounts && activeTab === 'settings-accounts') {
      setActiveTab('dashboard');
      setOpenTabs((prev) => prev.filter((tab) => tab.id !== 'settings-accounts'));
    }
  }, [activeTab, canManageAccounts]);

  const renderContent = () => {
    if (activeTab === 'production' || activeTab.startsWith('production#')) {
      const sessionMode = openTabs.find((t) => t.id === activeTab)?.producerSessionMode ?? 'default';
      return (
        <React.Fragment>
          <VideoProducer
            instanceId={activeTab}
            sessionMode={sessionMode}
            initialData={activeTab === 'production' ? productionData : undefined}
            onGoToVideoLibrary={() => handleSetActiveTab('tasks')}
            onNewBlankPage={openNewProducerBlank}
            onCloneToNewPage={openClonedProducer}
          />
        </React.Fragment>
      );
    }
    switch (activeTab) {
      case 'dashboard':
        return <DashboardOverview
          onOpenTasks={() => handleSetActiveTab('tasks')}
          onOpenBooks={() => handleSetActiveTab('books')}
          onOpenMaterials={() => handleSetActiveTab('materials')}
        />;
      case 'books':
        return <BookLibrary
          onGoToProduce={handleGoToProduce}
          onGoToVideoLibrary={() => handleSetActiveTab('tasks')}
          onViewNovelDetail={handleViewNovelDetail}
        />;
      case 'tasks':
        return <TaskList />;
      case 'materials-bg':
        return <MaterialHub initialType="Background" viewKey="materials-bg" />;
      case 'materials-music':
        return <MaterialHub initialType="BGM" viewKey="materials-music" />;
      case 'materials-end':
        return <MaterialHub initialType="EndFrame" viewKey="materials-end" />;
      case 'materials-top':
        return <MaterialHub initialType="TopLayer" viewKey="materials-top" />;
      case 'materials':
        return <MaterialHub viewKey="materials" />;
      case 'tomato-novels':
        return <TomatoNovelLibrary 
          onGoToProduce={handleGoToProduce}
        />;
      case 'ai-templates':
        return <AITemplates />;
      case 'settings-accounts':
        return authUser ? <AccountManagement currentUser={authUser} /> : null;
      case 'distribution-records':
        return <DistributionRecords />;
      case 'novel-detail':
        return novelDetail ? (
          <NovelDetailPage
            bookId={novelDetail.bookId}
            title={novelDetail.title}
            onGoToProduce={handleGoToProduce}
          />
        ) : null;
      default:
        return <DashboardOverview
          onOpenTasks={() => handleSetActiveTab('tasks')}
          onOpenBooks={() => handleSetActiveTab('books')}
          onOpenMaterials={() => handleSetActiveTab('materials')}
        />;
    }
  };

  if (isAuthLoading && !authUser) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 text-sm font-medium text-slate-500">
        正在检查登录状态...
      </div>
    );
  }

  if (!authUser) {
    return (
      <LoginScreen
        isSubmitting={isAuthLoading}
        error={authError}
        onSubmit={handleLogin}
      />
    );
  }

  return (
    <div className="flex h-screen bg-slate-100 overflow-hidden font-sans text-slate-800">
      <Sidebar activeTab={activeTab} setActiveTab={handleSetActiveTab} currentUser={authUser} />
      
      <main className="flex-1 flex flex-col overflow-hidden">
        {/* Header Section */}
        <div className="bg-white border-b border-slate-200 z-40">
          <header className="h-14 px-6 flex items-center justify-between">
            <div className="flex items-center gap-6">
              <div className="flex items-center gap-2">
                 <div className="flex -space-x-1">
                   <div className="w-2.5 h-2.5 rounded-full bg-red-400"></div>
                   <div className="w-2.5 h-2.5 rounded-full bg-amber-400"></div>
                   <div className="w-2.5 h-2.5 rounded-full bg-emerald-400"></div>
                 </div>
              </div>
            </div>
            
            <div className="flex items-center gap-4">
               <button
                 type="button"
                 onClick={() => void refreshApiHealth({ force: true })}
                 title={
                   apiBanner.kind === 'offline'
                     ? `${apiBanner.message} — 点击重新检查 /api/health`
                     : '点击重新检查本地 API（/api/health）'
                 }
                 className={`flex items-center gap-2 px-3 py-1 border rounded-lg text-[10px] font-bold tracking-tight transition-colors ${
                   apiBanner.kind === 'ok'
                     ? 'bg-emerald-50 border-emerald-100 text-emerald-700'
                     : apiBanner.kind === 'degraded'
                       ? 'bg-amber-50 border-amber-100 text-amber-800'
                       : apiBanner.kind === 'offline'
                         ? 'bg-rose-50 border-rose-100 text-rose-700'
                         : 'bg-slate-50 border-slate-100 text-slate-400'
                 }`}
               >
                  <span
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      apiBanner.kind === 'ok'
                        ? 'bg-emerald-500'
                        : apiBanner.kind === 'degraded'
                          ? 'bg-amber-500'
                          : apiBanner.kind === 'offline'
                            ? 'bg-rose-500'
                            : 'bg-slate-400 animate-pulse'
                    }`}
                  />
                  {apiBanner.kind === 'checking' && '正在检查 API…'}
                  {apiBanner.kind === 'ok' && '环境与 API 正常'}
                  {apiBanner.kind === 'degraded' && 'API 已连接 · 环境未就绪'}
                  {apiBanner.kind === 'offline' && 'API 离线（详见悬停说明）'}
               </button>
               <button className="p-1.5 text-slate-400 hover:text-slate-600 transition-colors">
                  <Maximize2 size={16} />
               </button>
               <div className="flex items-center gap-3 border-l border-slate-200 pl-4 ml-2">
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-bold text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-700"
                  >
                    <LogOut size={13} />
                    退出
                  </button>
                  <div className="text-right">
                    <p className="text-xs font-bold text-slate-700">{authUser.nickname || authUser.username}</p>
                    <p className="text-[10px] font-medium text-slate-400">
                      {authUser.accountType === 'Primary' ? '主账户' : '子账号'} · {authUser.roleGroup}
                    </p>
                  </div>
	                  <button
	                    type="button"
	                    onClick={openProfileModal}
	                    className="w-7 h-7 rounded-full bg-slate-200 border border-white shadow-sm overflow-hidden transition hover:ring-2 hover:ring-blue-200"
	                    title="修改个人资料"
	                  >
	                    <img src={`https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(authUser.username)}`} alt="Avatar" referrerPolicy="no-referrer" />
	                  </button>
	               </div>
	            </div>
	          </header>

	          {authUser && isProfileModalOpen && (
	            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 px-4">
	              <div className="w-full max-w-lg overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
	                <div className="flex items-start justify-between border-b border-slate-100 px-6 py-5">
	                  <div>
	                    <p className="text-xs font-black uppercase tracking-[0.18em] text-blue-500">个人账号</p>
	                    <h3 className="mt-1 text-xl font-black text-slate-900">修改名字和密码</h3>
	                    <p className="mt-1 text-xs text-slate-500">
	                      {authUser.accountType === 'Primary' ? '主账户' : '子账号'} · {authUser.username}
	                    </p>
	                  </div>
	                  <button
	                    type="button"
	                    onClick={() => setIsProfileModalOpen(false)}
	                    className="rounded-xl p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
	                  >
	                    <X size={18} />
	                  </button>
	                </div>
	                <div className="space-y-5 px-6 py-5">
	                  <label className="block">
	                    <span className="mb-2 flex items-center gap-2 text-xs font-black text-slate-600">
	                      <UserRound size={14} />
	                      显示名字
	                    </span>
	                    <input
	                      value={profileNickname}
	                      onChange={(event) => setProfileNickname(event.target.value)}
	                      className="w-full rounded-2xl border border-slate-200 px-4 py-3 text-sm font-bold text-slate-800 outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
	                      placeholder="请输入你的名字"
	                    />
	                  </label>
	                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
	                    <div className="mb-3 flex items-center gap-2 text-xs font-black text-slate-600">
	                      <LockKeyhole size={14} />
	                      修改密码
	                    </div>
	                    <div className="grid gap-3">
	                      <input
	                        type="password"
	                        value={profileCurrentPassword}
	                        onChange={(event) => setProfileCurrentPassword(event.target.value)}
	                        className="w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
	                        placeholder="当前密码（修改密码时必填）"
	                        autoComplete="current-password"
	                      />
	                      <input
	                        type="password"
	                        value={profileNewPassword}
	                        onChange={(event) => setProfileNewPassword(event.target.value)}
	                        className="w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
	                        placeholder="新密码（至少 6 位，不修改可留空）"
	                        autoComplete="new-password"
	                      />
	                      <input
	                        type="password"
	                        value={profileConfirmPassword}
	                        onChange={(event) => setProfileConfirmPassword(event.target.value)}
	                        className="w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-100"
	                        placeholder="再次输入新密码"
	                        autoComplete="new-password"
	                      />
	                    </div>
	                  </div>
	                  {profileError && (
	                    <div className="rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm font-bold text-rose-700">
	                      {profileError}
	                    </div>
	                  )}
	                  {profileMessage && (
	                    <div className="rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-700">
	                      {profileMessage}
	                    </div>
	                  )}
	                </div>
	                <div className="flex justify-end gap-3 border-t border-slate-100 bg-slate-50 px-6 py-4">
	                  <button
	                    type="button"
	                    onClick={() => setIsProfileModalOpen(false)}
	                    className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold text-slate-600 transition hover:bg-white"
	                  >
	                    取消
	                  </button>
	                  <button
	                    type="button"
	                    disabled={isProfileSaving}
	                    onClick={() => void handleSaveProfile()}
	                    className="rounded-xl bg-blue-600 px-5 py-2 text-sm font-black text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
	                  >
	                    {isProfileSaving ? '保存中…' : '保存修改'}
	                  </button>
	                </div>
	              </div>
	            </div>
	          )}

	          {/* Dynamic Tabs Bar */}
          <div className="h-11 px-6 flex items-end gap-1 bg-slate-50 overflow-x-auto no-scrollbar">
            {openTabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`group relative h-9 px-4 flex items-center gap-2 rounded-t-lg transition-all border-x border-t whitespace-nowrap text-xs font-bold ${
                  activeTab === tab.id 
                    ? 'bg-white border-slate-200 text-blue-600 shadow-[0_-2px_0_0_#2563eb_inset]' 
                    : 'bg-transparent border-transparent text-slate-400 hover:text-slate-600'
                }`}
              >
                <span>{getTabLabel(tab.id, tab.label)}</span>
                {openTabs.length > 1 && (
                  <X 
                    size={12} 
                    className={`shrink-0 transition-opacity ${activeTab === tab.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'} hover:bg-slate-100 rounded-sm`} 
                    onClick={(e) => closeTab(e, tab.id)}
                  />
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Action Bar (Optional but common in screenshots) */}
        <div className="px-8 py-3 flex items-center justify-between bg-white border-b border-slate-200">
           <div className="flex items-center gap-3">
              <button className="p-1 px-3 bg-slate-800 text-white rounded text-xs font-bold flex items-center gap-2 hover:bg-slate-700 transition-all">
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
              </button>
           </div>
           
           <div className="relative">
              <input 
                type="text" 
                placeholder="搜索全局资源..." 
                className="w-64 pl-4 pr-10 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-blue-500/20 transition-all"
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-300">
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
              </div>
           </div>
        </div>

        {/* Main Content Scrollable Area */}
        <div className="flex-1 overflow-auto bg-slate-50 relative custom-scrollbar">
          <div className="p-6">
            <div
              className="animate-in fade-in slide-in-from-bottom-2 duration-300"
            >
              {renderContent()}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
