import React from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  variant?: 'header' | 'sidebar';
  systemName?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'header', systemName }) => {
  const { canInstall, isIOS, showIOSGuide, setShowIOSGuide, promptInstall } = usePWAInstall();
  const displayName = systemName?.trim() || 'التطبيق';

  if (!canInstall) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => void promptInstall()}
        className={
          variant === 'sidebar'
            ? 'w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold cursor-pointer'
            : 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#C89B3C]/60 bg-[#FAF8F3] hover:bg-[#F3E9CF] text-[#132238] text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer'
        }
        title="تثبيت التطبيق على الهاتف أو الكمبيوتر لتلقي التنبيهات فوراً"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className={variant === 'header' ? 'hidden sm:inline' : ''}>تثبيت التطبيق</span>
      </button>

      {showIOSGuide && isIOS && (
        <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white border border-[#E5E1D8] rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#132238]">تثبيت {displayName} على الآيفون</h3>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="p-1 text-slate-400 hover:text-[#132238] cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              لتلقي إشعارات الهاتف وتشغيل النظام كتطبيق مستقل على iPhone أو iPad:
            </p>
            <ol className="space-y-2 text-xs text-[#132238] list-decimal pr-4">
              <li className="leading-relaxed">
                اضغط على زر المشاركة <Share className="w-3.5 h-3.5 inline text-[#9A7222] mx-0.5" /> في أسفل أو أعلى متصفح Safari.
              </li>
              <li className="leading-relaxed">
                اختر <strong>إضافة إلى الشاشة الرئيسية (Add to Home Screen)</strong> ثم اضغط إضافة.
              </li>
              <li className="leading-relaxed">
                افتح التطبيق من الشاشة الرئيسية ثم فعّل الإشعارات من أيقونة الجرس.
              </li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full py-2 bg-[#132238] text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              فهمت
            </button>
          </div>
        </div>
      )}
    </>
  );
};
