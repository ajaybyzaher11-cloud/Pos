import React from 'react';
import { RefreshCw, Store, WifiOff } from 'lucide-react';

interface OfflineScreenProps {
  systemName?: string;
  systemLogoUrl?: string | null;
  retrying?: boolean;
  onRetry: () => void;
}

export const OfflineScreen: React.FC<OfflineScreenProps> = ({
  systemName,
  systemLogoUrl,
  retrying = false,
  onRetry,
}) => {
  const title = systemName?.trim() || 'بازار كليوباترا';

  return (
    <div className="min-h-[100dvh] bg-[#F6F5F0] flex flex-col items-center justify-center p-4 sm:p-5 overflow-y-auto">
      <div className="w-full max-w-sm bg-white border border-[#E5E1D8] rounded-3xl overflow-hidden shadow-lg my-auto">
        <div className="bg-[#132238] px-6 py-5 text-white flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-[#C89B3C]/20 border border-[#C89B3C]/40 flex items-center justify-center text-[#E5BD67] overflow-hidden shrink-0">
            {systemLogoUrl ? (
              <img
                src={systemLogoUrl}
                alt={title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <Store className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-bold truncate">{title}</h1>
            <p className="text-[11px] text-slate-300 truncate">نظام إدارة المبيعات والمخزون</p>
          </div>
        </div>

        <div className="p-7 text-center space-y-5">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-[#FAF8F3] border border-[#E5E1D8] flex items-center justify-center text-[#132238]">
            <WifiOff className="w-8 h-8 text-[#9A7222]" />
          </div>

          <div className="space-y-2">
            <h2 className="text-lg font-extrabold text-[#132238]">لا يوجد اتصال بالإنترنت</h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              يرجى التحقق من اتصال الواي فاي أو بيانات الهاتف. سيعود التطبيق للعمل تلقائياً فور عودة الشبكة.
            </p>
          </div>

          <button
            type="button"
            disabled={retrying}
            onClick={onRetry}
            className="w-full h-12 rounded-xl bg-[#132238] hover:bg-[#1C3150] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors active:scale-[0.98] disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
            <span>{retrying ? 'جاري فحص الاتصال...' : 'إعادة المحاولة'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface OfflineBannerProps {
  onRetry: () => void;
  retrying?: boolean;
}

export const OfflineBanner: React.FC<OfflineBannerProps> = ({ onRetry, retrying = false }) => {
  return (
    <div
      role="status"
      className="bg-[#132238] text-white rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 shadow-sm border border-[#C89B3C]/40"
    >
      <div className="flex items-center gap-2.5 min-w-0 text-xs">
        <WifiOff className="w-4 h-4 text-[#E5BD67] shrink-0" />
        <span className="font-medium truncate">لا يوجد اتصال بالإنترنت — سيعود التحديث فور عودة الشبكة</span>
      </div>
      <button
        type="button"
        disabled={retrying}
        onClick={onRetry}
        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#C89B3C] text-[#132238] text-[11px] font-bold shrink-0 cursor-pointer disabled:opacity-60"
      >
        <RefreshCw className={`w-3 h-3 ${retrying ? 'animate-spin' : ''}`} />
        <span>تحديث</span>
      </button>
    </div>
  );
};
