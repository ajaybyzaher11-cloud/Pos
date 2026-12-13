import React, { useState } from 'react';
import { Lock, ShieldCheck, Store, User } from 'lucide-react';
import { apiFetch, setAuthToken } from '../api.ts';
import { unlockNotificationAudio } from '../utils/notificationSound.ts';
import type { PublicUser } from '../types.ts';

interface AuthScreenProps {
  needsBootstrap: boolean;
  sessionNotice?: string | null;
  onAuthenticated: (user: PublicUser, token: string) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ needsBootstrap, sessionNotice, onAuthenticated }) => {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    unlockNotificationAudio();
    setError(null);
    setLoading(true);
    try {
      const endpoint = needsBootstrap ? '/api/auth/bootstrap' : '/api/auth/login';
      const body = needsBootstrap ? { name, username, password } : { username, password };
      const res = await apiFetch<{ token: string; user: PublicUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إتمام العملية');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F5F0] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
        <div className="bg-[#132238] px-6 py-7 text-white">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-lg bg-[#C89B3C]/20 border border-[#C89B3C]/40 flex items-center justify-center text-[#E5BD67]">
              {needsBootstrap ? <ShieldCheck className="w-6 h-6" /> : <Store className="w-6 h-6" />}
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight">بازار كليوباترا</h1>
              <p className="text-xs text-slate-300 mt-0.5">نظام إدارة المبيعات والمخزون</p>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div>
            <h2 className="text-lg font-bold text-[#132238]">
              {needsBootstrap ? 'إعداد حساب الأدمن الأساسي (أول تشغيل)' : 'تسجيل الدخول إلى النظام'}
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              {needsBootstrap
                ? 'أنشئ حساب صاحب البازار (Super Admin) للتحكم الكامل وإضافة المشرفين والبائعين.'
                : 'أدخل اسم المستخدم وكلمة المرور للمتابعة.'}
            </p>
          </div>

          {(error || sessionNotice) && (
            <div
              className={`px-3.5 py-2.5 rounded-lg text-sm border ${
                error
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              {error ?? sessionNotice}
            </div>
          )}

          {needsBootstrap && (
            <div>
              <label className="block text-sm font-medium text-[#132238] mb-1.5">الاسم الكامل لصاحب البازار</label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="مثال: صاحب البازار"
                  className="w-full pr-10 pl-3 py-2.5 border border-[#D8D3C8] rounded-lg text-sm focus:outline-none focus:border-[#132238]"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-[#132238] mb-1.5">اسم المستخدم</label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="username"
                dir="ltr"
                className="w-full pr-10 pl-3 py-2.5 border border-[#D8D3C8] rounded-lg text-sm text-right focus:outline-none focus:border-[#132238]"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-[#132238] mb-1.5">كلمة المرور</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                required
                minLength={needsBootstrap ? 6 : 1}
                autoComplete={needsBootstrap ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                dir="ltr"
                className="w-full pr-10 pl-3 py-2.5 border border-[#D8D3C8] rounded-lg text-sm text-right focus:outline-none focus:border-[#132238]"
              />
            </div>
            {needsBootstrap && (
              <p className="text-xs text-slate-500 mt-1">يجب ألا تقل كلمة المرور عن 6 أحرف.</p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 bg-[#132238] hover:bg-[#1C3150] text-white font-semibold rounded-lg text-sm transition-colors disabled:opacity-50 cursor-pointer"
          >
            {loading
              ? 'جاري التنفيذ...'
              : needsBootstrap
                ? 'إنشاء حساب الأدمن الأساسي والدخول'
                : 'تسجيل الدخول'}
          </button>
        </form>
      </div>
    </div>
  );
};
