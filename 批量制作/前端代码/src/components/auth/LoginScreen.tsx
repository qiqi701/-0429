import React from 'react';
import { AlertCircle, LockKeyhole, UserRound } from 'lucide-react';

interface LoginScreenProps {
  isSubmitting: boolean;
  error: string | null;
  onSubmit: (payload: { username: string; password: string }) => Promise<void> | void;
}

export default function LoginScreen({ isSubmitting, error, onSubmit }: LoginScreenProps) {
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onSubmit({ username: username.trim(), password });
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#edf2fb] text-slate-800">
      <div className="absolute inset-0">
        <img
          src="/login-bg-reference.png"
          alt=""
          className="h-full w-full object-cover object-left-center"
        />
        <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(243,246,253,0.18)_0%,rgba(243,246,253,0.08)_44%,rgba(243,246,253,0.76)_74%,rgba(243,246,253,0.92)_100%)]" />
      </div>

      <div className="relative mx-auto flex min-h-screen max-w-[1600px] items-center justify-end px-4 py-8 sm:px-8 lg:px-12 xl:pr-28">
        <div className="w-full max-w-[440px] rounded-[30px] border border-white/90 bg-white/92 px-8 py-10 shadow-[0_24px_55px_rgba(148,163,184,0.22)] backdrop-blur">
          <form onSubmit={handleSubmit}>
            <div className="space-y-3 text-center">
              <h1 className="text-[22px] font-black tracking-[-0.04em] text-slate-700 sm:text-[27px]">
                星读小说视频制作
              </h1>
              <p className="text-[15px] font-semibold tracking-[0.04em] text-[#4d5d91]">你好，欢迎登录</p>
            </div>

            {error && (
              <div className="mt-6 flex items-start gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                <AlertCircle size={18} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="mt-10 space-y-6">
              <label className="block">
                <div className="flex items-center gap-3 rounded-xl border border-[#d8dff0] bg-white px-4 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.7)] transition focus-within:border-[#6d84ff] focus-within:shadow-[0_0_0_4px_rgba(109,132,255,0.08)]">
                  <UserRound size={16} className="text-slate-300" />
                  <span className="text-xs font-bold text-slate-300">用户名</span>
                  <input
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    className="min-w-0 flex-1 bg-transparent text-sm text-slate-700 outline-none"
                    autoComplete="username"
                  />
                </div>
              </label>

              <label className="block">
                <div className="flex items-center gap-3 rounded-xl border border-[#d8dff0] bg-white px-4 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.7)] transition focus-within:border-[#6d84ff] focus-within:shadow-[0_0_0_4px_rgba(109,132,255,0.08)]">
                  <LockKeyhole size={16} className="text-slate-300" />
                  <span className="text-xs font-bold text-slate-300">密码</span>
                  <input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="min-w-0 flex-1 bg-transparent text-sm text-slate-700 outline-none"
                    autoComplete="current-password"
                  />
                </div>
              </label>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="mt-7 flex w-full items-center justify-center rounded-xl bg-[linear-gradient(90deg,#4d66e8,#6478ea)] px-4 py-3.5 text-sm font-bold text-white shadow-[0_16px_28px_rgba(99,102,241,0.24)] transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? '登录中...' : '登录'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
