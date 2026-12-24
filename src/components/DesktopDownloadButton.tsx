import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Laptop,
  Loader2,
  Monitor,
  RefreshCw,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface DesktopAssetInfo {
  url: string;
  name: string;
  size: number | null;
}

interface DesktopLatestResponse {
  available: boolean;
  version: string | null;
  publishedAt: string | null;
  releasesUrl: string;
  assets: {
    win: DesktopAssetInfo | null;
    winPortable: DesktopAssetInfo | null;
    mac: DesktopAssetInfo | null;
    linux: DesktopAssetInfo | null;
  };
}

type DetectedOS = 'win' | 'mac' | 'linux' | 'mobile' | 'unknown';

interface DesktopDownloadButtonProps {
  variant?: 'auth' | 'header' | 'sidebar';
  systemName?: string;
}

function detectPlatform(): { os: DetectedOS; isElectron: boolean } {
  if (typeof navigator === 'undefined') {
    return { os: 'unknown', isElectron: false };
  }
  const ua = navigator.userAgent || '';
  const isElectron = /\bElectron\//i.test(ua);
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) {
    return { os: 'mobile', isElectron };
  }
  if (/Win/i.test(ua)) return { os: 'win', isElectron };
  if (/Mac/i.test(ua)) return { os: 'mac', isElectron };
  if (/Linux|X11/i.test(ua)) return { os: 'linux', isElectron };
  return { os: 'unknown', isElectron };
}

function formatFileSize(bytes: number | null): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function osLabel(os: DetectedOS): string {
  switch (os) {
    case 'win':
      return 'Windows';
    case 'mac':
      return 'macOS';
    case 'linux':
      return 'Linux';
    default:
      return 'سطح المكتب';
  }
}

export const DesktopDownloadButton: React.FC<DesktopDownloadButtonProps> = ({
  variant = 'auth',
  systemName,
}) => {
  const { os, isElectron } = useMemo(() => detectPlatform(), []);
  const { canInstall, isInstalled, isIOS, promptInstall } = usePWAInstall();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [release, setRelease] = useState<DesktopLatestResponse | null>(null);
  const [installingPwa, setInstallingPwa] = useState(false);

  const appTitle = systemName?.trim() || 'نظام إدارة المبيعات والمخزون';

  const fetchLatest = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const res = await fetch('/api/desktop/latest', { cache: 'no-store' });
      if (!res.ok) throw new Error('failed');
      const data = (await res.json()) as DesktopLatestResponse;
      setRelease(data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void fetchLatest();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, fetchLatest]);

  if (isElectron) return null;

  const handleInstallPwa = async () => {
    setInstallingPwa(true);
    try {
      await promptInstall();
    } finally {
      setInstallingPwa(false);
    }
  };

  type PlatformEntry = {
    key: 'win' | 'winPortable' | 'mac' | 'linux';
    title: string;
    subtitle: string;
    asset: DesktopAssetInfo | null;
    isRecommended: boolean;
  };

  const candidates: PlatformEntry[] = release
    ? [
        {
          key: 'win',
          title: 'Windows (ملف التثبيت)',
          subtitle: 'ملف تثبيت مباشر EXE متوافق مع ويندوز 10 و 11',
          asset: release.assets.win,
          isRecommended: os === 'win',
        },
        {
          key: 'winPortable',
          title: 'Windows (نسخة محمولة)',
          subtitle: 'تعمل فوراً بدون تثبيت',
          asset: release.assets.winPortable,
          isRecommended: false,
        },
        {
          key: 'mac',
          title: 'macOS',
          subtitle: 'نسخة أجهزة ماك (DMG / ZIP)',
          asset: release.assets.mac,
          isRecommended: os === 'mac',
        },
        {
          key: 'linux',
          title: 'Linux',
          subtitle: 'ملف AppImage أو DEB',
          asset: release.assets.linux,
          isRecommended: os === 'linux',
        },
      ]
    : [];

  const orderedPlatforms: PlatformEntry[] = candidates
    .filter((item) => Boolean(item.asset))
    .sort((a, b) => Number(b.isRecommended) - Number(a.isRecommended));

  const hasDirectDownloads = orderedPlatforms.length > 0;
  const canShowPwaFallback = !isInstalled && !isIOS;

  const buttonNode = (() => {
    if (variant === 'header') {
      return (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="تحميل نسخة سطح المكتب"
          aria-label="تحميل نسخة سطح المكتب"
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#E5E1D8] hover:border-[#C89B3C] bg-white text-[#132238] text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
        >
          <Monitor className="w-3.5 h-3.5 text-[#C89B3C]" />
          <span className="hidden md:inline">نسخة سطح المكتب</span>
        </button>
      );
    }

    if (variant === 'sidebar') {
      return (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-white transition-colors cursor-pointer"
        >
          <Monitor className="w-4 h-4 text-[#E5BD67]" />
          <span>تحميل نسخة سطح المكتب</span>
        </button>
      );
    }

    return (
      <div className="border-t border-[#E5E1D8] bg-[#FAF8F3] px-6 py-4">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-[#D8D3C8] hover:border-[#C89B3C] bg-white hover:bg-[#FFFDF7] text-[#132238] transition-all cursor-pointer group"
        >
          <div className="flex items-center gap-3 min-w-0 text-right">
            <div className="w-10 h-10 rounded-lg bg-[#132238] text-[#E5BD67] flex items-center justify-center shrink-0 group-hover:bg-[#1C3150] transition-colors">
              <Monitor className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-[#132238] truncate">
                تحميل نسخة سطح المكتب
              </div>
              <div className="text-[11px] text-slate-600 truncate">
                تثبيت التطبيق على الحاسوب أو اللابتوب ({osLabel(os)})
              </div>
            </div>
          </div>
          <div className="w-8 h-8 rounded-lg bg-[#C89B3C]/15 text-[#9A7421] flex items-center justify-center shrink-0 group-hover:bg-[#C89B3C] group-hover:text-[#132238] transition-colors">
            <Download className="w-4 h-4" />
          </div>
        </button>
      </div>
    );
  })();

  const modalNode =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[100] bg-[#132238]/60 backdrop-blur-xs flex items-center justify-center p-4"
            dir="rtl"
            onClick={() => setOpen(false)}
          >
            <div
              className="w-full max-w-lg bg-white border border-[#E5E1D8] rounded-2xl shadow-2xl overflow-hidden max-h-[90dvh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-[#132238] px-5 py-4 text-white flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-[#C89B3C]/20 border border-[#C89B3C]/40 flex items-center justify-center text-[#E5BD67] shrink-0">
                    <Laptop className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-bold truncate">تحميل نسخة سطح المكتب</h3>
                    <p className="text-xs text-slate-300 truncate">{appTitle}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="إغلاق"
                  className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5 space-y-4 overflow-y-auto">
                {loading ? (
                  <div className="py-10 flex flex-col items-center justify-center gap-3 text-slate-600">
                    <Loader2 className="w-7 h-7 animate-spin text-[#C89B3C]" />
                    <p className="text-sm font-medium">جاري فحص آخر إصدار لسطح المكتب...</p>
                  </div>
                ) : error ? (
                  <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 space-y-3">
                    <p className="text-sm font-semibold">تعذر التحقق من ملفات التثبيت الآن.</p>
                    <button
                      type="button"
                      onClick={() => void fetchLatest()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-bold text-red-700 hover:bg-red-100 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      إعادة المحاولة
                    </button>
                  </div>
                ) : hasDirectDownloads ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs text-slate-600">
                      <span className="font-semibold text-[#132238]">
                        اختر النسخة المناسبة لجهازك
                      </span>
                      {release?.version && (
                        <span className="px-2 py-0.5 rounded-md bg-[#FAF8F3] border border-[#E5E1D8] font-mono-num text-[#132238]">
                          {release.version}
                        </span>
                      )}
                    </div>

                    {orderedPlatforms.map((item) => {
                      const sizeLabel = formatFileSize(item.asset?.size ?? null);
                      return (
                        <a
                          key={item.key}
                          href={item.asset!.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`flex items-center justify-between gap-3 p-3.5 rounded-xl border transition-all ${
                            item.isRecommended
                              ? 'border-[#C89B3C] bg-[#FFFDF7] hover:bg-[#FCF6E5]'
                              : 'border-[#E5E1D8] bg-white hover:border-[#132238]/40'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-bold text-[#132238]">{item.title}</span>
                              {item.isRecommended && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#C89B3C] text-[#132238]">
                                  موصى به لجهازك
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-600 mt-0.5">{item.subtitle}</p>
                            {sizeLabel && (
                              <p className="text-[11px] text-slate-500 mt-1 font-mono-num" dir="ltr">
                                {item.asset!.name} · {sizeLabel}
                              </p>
                            )}
                          </div>
                          <div className="w-9 h-9 rounded-lg bg-[#132238] text-[#E5BD67] flex items-center justify-center shrink-0">
                            <Download className="w-4 h-4" />
                          </div>
                        </a>
                      );
                    })}

                    <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] text-[11px] text-slate-700 leading-relaxed space-y-1">
                      <p>
                        <strong className="text-[#132238]">ربط بياناتك السحابية:</strong> يعمل البرنامج محلياً بدون إنترنت، أو يمكنك ربطه بنسختك السحابية من القائمة العلوية: <strong className="text-[#132238]">ملف ← إعدادات الاتصال بالخادم</strong>.
                      </p>
                      <p>
                        <strong className="text-[#132238]">ملاحظة ويندوز:</strong> إذا ظهرت رسالة حماية ويندوز عند التثبيت، اضغط «معلومات إضافية» ثم «تشغيل على أي حال».
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] space-y-2">
                    <div className="text-sm font-bold text-[#132238]">
                      ملف التثبيت المباشر غير منشور بعد
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      لم يتم رفع ملف تثبيت مباشر للحاسوب حتى الآن على صفحة الإصدارات. يمكنك تثبيت
                      التطبيق فوراً كبرنامج سطح مكتب من المتصفح بالأسفل، أو فتح صفحة الإصدارات
                      للمتابعة.
                    </p>
                  </div>
                )}

                {canShowPwaFallback && (
                  <div className="p-4 rounded-xl border border-[#E5E1D8] bg-white space-y-3">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      <div className="text-xs text-slate-700 leading-relaxed">
                        <span className="font-bold text-[#132238] block mb-0.5">
                          تثبيت سريع كبرنامج سطح مكتب
                        </span>
                        {canInstall
                          ? 'اضغط الزر بالأسفل ليتم إضافة التطبيق كأيقونة مستقلة على جهازك ويعمل في نافذة خاصة بدون شريط المتصفح.'
                          : 'افتح الرابط في متصفح Chrome أو Edge على الحاسوب، ثم اضغط أيقونة التثبيت في شريط العنوان أو من القائمة اختر «تثبيت التطبيق».'}
                      </div>
                    </div>
                    {canInstall && (
                      <button
                        type="button"
                        onClick={() => void handleInstallPwa()}
                        disabled={installingPwa}
                        className="w-full py-2.5 px-4 rounded-xl bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
                      >
                        <Download className="w-4 h-4" />
                        {installingPwa ? 'جاري فتح نافذة التثبيت...' : 'تثبيت التطبيق على الجهاز الآن'}
                      </button>
                    )}
                  </div>
                )}

                {isInstalled && !hasDirectDownloads && (
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>التطبيق مثبت حالياً على هذا الجهاز ويعمل كبرنامج مستقل.</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E5E1D8]">
                  <a
                    href={release?.releasesUrl || 'https://github.com/ajaybyzaher11-cloud/Pos/releases'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#132238] hover:text-[#9A7421] transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    صفحة الإصدارات
                  </a>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="px-4 py-1.5 rounded-lg bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-semibold cursor-pointer"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      {buttonNode}
      {modalNode}
    </>
  );
};
