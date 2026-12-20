import React from 'react';
import { Check, RefreshCw, Sparkles, X } from 'lucide-react';
import { BrandLogo } from './BrandLogo.tsx';
import type { AppUpdateState } from '../utils/appUpdater.ts';

interface AppUpdateOverlaysProps {
  state: AppUpdateState;
  systemName?: string;
  systemLogoUrl?: string | null;
  allowDynamicIconFallback?: boolean;
  onApply: () => void;
  onDismissBanner: () => void;
  onClearJustUpdated: () => void;
}

export const AppUpdateOverlays: React.FC<AppUpdateOverlaysProps> = ({
  state,
  systemName,
  systemLogoUrl,
  allowDynamicIconFallback = false,
  onApply,
  onDismissBanner,
  onClearJustUpdated,
}) => {
  const brandTitle = systemName?.trim() || 'التطبيق';

  if (state.updateAvailable && !state.dismissedBanner) {
    return (
      <div
        role="alertdialog"
        aria-live="assertive"
        className="fixed bottom-4 left-3 right-3 sm:right-auto sm:left-4 sm:w-[25rem] z-[110] bg-[#132238] text-white border-2 border-[#C89B3C] rounded-2xl p-4 shadow-2xl space-y-3"
      >
        <div className="flex items-start gap-3">
          <BrandLogo
            logoUrl={systemLogoUrl}
            alt={brandTitle}
            allowDynamicFallback={allowDynamicIconFallback}
            className="w-10 h-10 rounded-xl bg-[#C89B3C]/20 border border-[#C89B3C]/50 shrink-0 mt-0.5"
            fallbackIcon={<Sparkles className="w-5 h-5 text-[#E5BD67]" />}
          />
          <div className="flex-1 min-w-0 space-y-1">
            <div className="flex items-center gap-1.5">
              <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <h3 className="text-sm font-extrabold text-[#E5BD67] truncate">
                يتوفر تحديث جديد — {brandTitle}
              </h3>
            </div>
            <p className="text-xs text-slate-200 leading-relaxed">
              اضغط تحديث لتثبيت النسخة الجديدة فوراً مع الاحتفاظ بجميع بياناتك وتسجيل دخولك كما هي.
            </p>
          </div>
          {!state.applying && (
            <button
              type="button"
              onClick={onDismissBanner}
              className="p-1 text-slate-300 hover:text-white cursor-pointer shrink-0"
              aria-label="إخفاء إشعار التحديث مؤقتاً"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={state.applying}
            onClick={onApply}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-extrabold disabled:opacity-70 cursor-pointer transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${state.applying ? 'animate-spin' : ''}`} />
            <span>{state.applying ? 'جاري تثبيت التحديث...' : 'تحديث الآن'}</span>
          </button>
          {!state.applying && (
            <button
              type="button"
              onClick={onDismissBanner}
              className="px-3.5 py-2.5 rounded-xl border border-white/25 hover:bg-white/10 text-white text-xs font-semibold cursor-pointer transition-colors"
            >
              لاحقاً
            </button>
          )}
        </div>
      </div>
    );
  }

  if (state.justUpdated) {
    return (
      <div
        role="status"
        className="fixed bottom-4 left-3 right-3 sm:right-auto sm:left-4 sm:w-[23rem] z-[110] bg-emerald-700 text-white border border-emerald-400/60 rounded-2xl px-4 py-3 shadow-2xl flex items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
            <Check className="w-4 h-4 text-white" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-extrabold truncate">تم تثبيت التحديث بنجاح</div>
            <div className="text-[11px] text-emerald-50">تم الاحتفاظ بجميع بياناتك وتسجيل دخولك.</div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClearJustUpdated}
          className="p-1 text-emerald-100 hover:text-white cursor-pointer shrink-0"
          aria-label="إغلاق الرسالة"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return null;
};
