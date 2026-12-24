import React, { useState } from 'react';
import { AlertTriangle, Database, Lock, RefreshCw, ShieldCheck, Store, User } from 'lucide-react';
import { apiFetch, setAuthToken } from '../api.ts';
import { unlockNotificationAudio } from '../utils/notificationSound.ts';
import { BrandLogo } from './BrandLogo.tsx';
import { DesktopDownloadButton } from './DesktopDownloadButton.tsx';
import type { PublicUser } from '../types.ts';

interface AuthScreenProps {
  needsBootstrap: boolean;
  persistentDbConfigured?: boolean;
  bootstrapError?: string | null;
  sessionNotice?: string | null;
  systemName?: string;
  systemLogoUrl?: string | null;
  allowDynamicIconFallback?: boolean;
  onRetryStatus?: () => Promise<void>;
  onAuthenticated: (user: PublicUser, token: string) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  needsBootstrap,
  persistentDbConfigured = true,
  bootstrapError,
  sessionNotice,
  systemName,
  systemLogoUrl,
  allowDynamicIconFallback = false,
  onRetryStatus,
  onAuthenticated,
}) => {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRetry = async () => {
    if (!onRetryStatus) return;
    setRetrying(true);
    try {
      await onRetryStatus();
    } finally {
      setRetrying(false);
    }
  };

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
    <div className="min-h-[100dvh] bg-[#F6F5F0] flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-md bg-white border border-[#E5E1D8] rounded-xl overflow-hidden my-auto">
        <div className="bg-[#132238] px-6 py-7 text-white">
          <div className="flex items-center gap-3">
            {!persistentDbConfigured ? (
              <div className="w-11 h-11 rounded-lg bg-[#C89B3C]/20 border border-[#C89B3C]/40 flex items-center justify-center text-[#E5BD67] overflow-hidden shrink-0">
                <Database className="w-6 h-6" />
              </div>
            ) : (
              <BrandLogo
                logoUrl={systemLogoUrl}
                alt={systemName?.trim() || 'إدارة المبيعات والمخزون'}
                allowDynamicFallback={allowDynamicIconFallback}
                className="w-11 h-11 rounded-lg bg-[#C89B3C]/20 border border-[#C89B3C]/40 text-[#E5BD67] shrink-0"
                fallbackIcon={needsBootstrap ? <ShieldCheck className="w-6 h-6" /> : <Store className="w-6 h-6" />}
              />
            )}
            <div className="min-w-0">
              <h1 className="text-xl font-bold tracking-tight truncate">
                {systemName?.trim() || 'إدارة المبيعات والمخزون'}
              </h1>
              {systemName?.trim() && systemName.trim() !== 'إدارة المبيعات والمخزون' && (
                <p className="text-xs text-slate-300 mt-0.5">نظام إدارة المبيعات والمخزون</p>
              )}
            </div>
          </div>
        </div>

        {!persistentDbConfigured ? (
          <div className="p-6 space-y-5">
            <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-lg p-3.5 text-amber-900">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-sm leading-relaxed">
                <p className="font-bold">يلزم ربط قاعدة بيانات دائمة قبل إنشاء الحسابات</p>
                <p className="mt-1 text-xs text-amber-800">
                  التطبيق يعمل حالياً على استضافة سحابية بدون قاعدة بيانات مربوطة، مما يؤدي لفقدان الحسابات
                  وإنهاء الجلسة تلقائياً بعد كل طلب.
                </p>
              </div>
            </div>

            <div className="bg-[#F9F8F4] border border-[#E5E1D8] rounded-lg p-4 space-y-2.5 text-sm text-[#132238]">
              <p className="font-bold">خطوات التشغيل الدائم على Vercel (مرة واحدة فقط):</p>
              <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-700 leading-relaxed">
                <li>
                  افتح مشروعك في لوحة <strong>Vercel</strong> وانتقل إلى تبويب <strong>Storage</strong>.
                </li>
                <li>
                  اضغط <strong>Create Database</strong> واختر <strong>Neon</strong> أو <strong>Postgres</strong>.
                </li>
                <li>
                  بعد إنشاء القاعدة اضغط <strong>Connect Project</strong> لربطها بالمشروع.
                </li>
                <li>
                  افتح تبويب <strong>Deployments</strong> واضغط <strong>Redeploy</strong> لآخر نسخة، ثم اضغط زر
                  الفحص بالأسفل.
                </li>
              </ol>
            </div>

            <button
              type="button"
              onClick={handleRetry}
              disabled={retrying}
              className="w-full py-2.5 px-4 bg-[#132238] hover:bg-[#1C3150] text-white font-semibold rounded-lg text-sm transition-colors disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
              {retrying ? 'جاري فحص الاتصال...' : 'إعادة فحص اتصال قاعدة البيانات'}
            </button>
          </div>
        ) : (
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

            {(error || bootstrapError || sessionNotice) && (
              <div
                className={`px-3.5 py-2.5 rounded-lg text-sm border space-y-2 ${
                  error || bootstrapError
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}
              >
                <p>{error ?? bootstrapError ?? sessionNotice}</p>
                {bootstrapError && onRetryStatus && (
                  <button
                    type="button"
                    onClick={handleRetry}
                    disabled={retrying}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold underline cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
                    إعادة المحاولة
                  </button>
                )}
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
              disabled={loading || Boolean(bootstrapError)}
              className="w-full py-2.5 px-4 bg-[#132238] hover:bg-[#1C3150] text-white font-semibold rounded-lg text-sm transition-colors disabled:opacity-50 cursor-pointer"
            >
              {loading
                ? 'جاري التنفيذ...'
                : needsBootstrap
                  ? 'إنشاء حساب الأدمن الأساسي والدخول'
                  : 'تسجيل الدخول'}
            </button>
          </form>
        )}

        <DesktopDownloadButton variant="auth" systemName={systemName} />
      </div>
    </div>
  );
};
