import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Lock,
  MessageSquare,
  RotateCcw,
  Save,
  ShieldAlert,
  Store,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../api.ts';
import type { SystemSettings } from '../types.ts';

interface SystemSettingsViewProps {
  systemSettings: SystemSettings;
  onSettingsUpdated: (next: SystemSettings) => Promise<void> | void;
  onFactoryResetComplete: () => Promise<void> | void;
}

async function prepareLogoBlob(file: File): Promise<{ blob: Blob; ext: string }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر قراءة ملف الصورة المختار'));
      el.src = objectUrl;
    });

    const size = 512;
    const natW = img.naturalWidth || size;
    const natH = img.naturalHeight || size;
    const minSide = Math.min(natW, natH);
    const sx = (natW - minSide) / 2;
    const sy = (natH - minSide) / 2;

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('تعذر تهيئة أداة تجهيز الشعار');
    }

    const outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    if (outputMime === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, size, size);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (res) => {
          if (res) resolve(res);
          else reject(new Error('تعذر تجهيز صورة الشعار'));
        },
        outputMime,
        0.92
      );
    });
    return { blob, ext: outputMime === 'image/png' ? 'png' : 'jpg' };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const SystemSettingsView: React.FC<SystemSettingsViewProps> = ({
  systemSettings,
  onSettingsUpdated,
  onFactoryResetComplete,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [systemName, setSystemName] = useState(systemSettings.system_name || 'بازار كليوباترا');

  useEffect(() => {
    setSystemName(systemSettings.system_name || 'بازار كليوباترا');
  }, [systemSettings.system_name]);
  const [savingName, setSavingName] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [brandingMsg, setBrandingMsg] = useState<string | null>(null);
  const [brandingError, setBrandingError] = useState<string | null>(null);

  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetPassword, setResetPassword] = useState('');
  const [resetAck, setResetAck] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    setBrandingMsg(null);
    setBrandingError(null);
    const trimmed = systemName.trim();
    if (trimmed.length < 2 || trimmed.length > 80) {
      setBrandingError('يرجى إدخال اسم النظام بين حرفين و80 حرفاً.');
      return;
    }
    setSavingName(true);
    try {
      const updated = await apiFetch<SystemSettings>('/api/system/settings', {
        method: 'PATCH',
        body: JSON.stringify({ system_name: trimmed }),
      });
      await onSettingsUpdated(updated);
      setSystemName(updated.system_name);
      setBrandingMsg('تم تحديث اسم النظام بنجاح.');
    } catch (err) {
      setBrandingError(err instanceof Error ? err.message : 'تعذر حفظ اسم النظام');
    } finally {
      setSavingName(false);
    }
  };

  const handleSelectLogo = async (file: File | undefined) => {
    if (!file) return;
    setBrandingMsg(null);
    setBrandingError(null);

    if (!file.type.startsWith('image/')) {
      setBrandingError('يرجى اختيار ملف صورة صالح.');
      return;
    }

    setLogoBusy(true);
    try {
      const { blob, ext } = await prepareLogoBlob(file);
      const fd = new FormData();
      fd.append('logo', blob, `system-logo.${ext}`);
      const updated = await apiFetch<SystemSettings>('/api/system/settings/logo', {
        method: 'POST',
        body: fd,
      });
      await onSettingsUpdated(updated);
      setBrandingMsg('تم تحديث صورة النظام وربطها تلقائياً بصورة المحادثة الجماعية.');
    } catch (err) {
      setBrandingError(err instanceof Error ? err.message : 'تعذر رفع صورة النظام');
    } finally {
      setLogoBusy(false);
    }
  };

  const handleDeleteLogo = async () => {
    setBrandingMsg(null);
    setBrandingError(null);
    setLogoBusy(true);
    try {
      const updated = await apiFetch<SystemSettings>('/api/system/settings/logo', {
        method: 'DELETE',
      });
      await onSettingsUpdated(updated);
      setBrandingMsg('تمت إزالة صورة النظام وصورة المحادثة الجماعية المرتبطة بها.');
    } catch (err) {
      setBrandingError(err instanceof Error ? err.message : 'تعذر إزالة صورة النظام');
    } finally {
      setLogoBusy(false);
    }
  };

  const handleExecuteFactoryReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError(null);
    if (!resetAck) {
      setResetError('يرجى وضع علامة التأكيد قبل تنفيذ تصفير النظام.');
      return;
    }
    if (!resetPassword) {
      setResetError('يرجى إدخال كلمة مرور حسابك الحالية للتأكيد.');
      return;
    }
    setResetBusy(true);
    try {
      await apiFetch<{ reset: boolean }>('/api/system/factory-reset', {
        method: 'POST',
        body: JSON.stringify({
          confirm_reset: true,
          password: resetPassword,
        }),
      });
      setResetPassword('');
      setResetAck(false);
      setShowResetConfirm(false);
      await onFactoryResetComplete();
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'تعذر تنفيذ إعادة ضبط النظام');
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#132238]">إعدادات النظام</h1>
          <p className="text-xs text-slate-600 mt-1">
            التحكم في اسم النظام وصورته المرتبطة بالمحادثة الجماعية، وإعادة ضبط النظام بالكامل (حصرية للإدارة).
          </p>
        </div>
      </div>

      {brandingError && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
          {brandingError}
        </div>
      )}

      {brandingMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          <span>{brandingMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* System Identity & Linked Group Chat Logo */}
        <section className="bg-white border border-[#E5E1D8] rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F0EDE6]">
            <div>
              <h2 className="text-base font-bold text-[#132238]">اسم وشعار النظام</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                يظهر الاسم والصورة في القائمة الجانبية وشاشة الدخول والإشعارات.
              </p>
            </div>
            <Store className="w-5 h-5 text-[#C89B3C] shrink-0" />
          </div>

          <form onSubmit={handleSaveName} className="space-y-3">
            <label className="block text-xs font-bold text-[#132238]">اسم النظام / البازار</label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={systemName}
                onChange={(e) => setSystemName(e.target.value)}
                placeholder="مثال: بازار كليوباترا"
                className="flex-1 px-3.5 py-2.5 border border-[#D8D3C8] rounded-lg text-sm text-[#132238] focus:outline-none focus:border-[#132238]"
              />
              <button
                type="submit"
                disabled={savingName}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold disabled:opacity-50 cursor-pointer shrink-0"
              >
                <Save className="w-4 h-4 text-[#E5BD67]" />
                <span>{savingName ? 'جاري الحفظ...' : 'حفظ الاسم'}</span>
              </button>
            </div>
          </form>

          <div className="pt-4 border-t border-[#F0EDE6] space-y-4">
            <div className="flex flex-col sm:flex-row items-center gap-4">
              <div className="w-20 h-20 rounded-2xl border border-[#E5E1D8] bg-[#132238] flex items-center justify-center overflow-hidden shrink-0">
                {systemSettings.system_logo_url ? (
                  <img
                    src={systemSettings.system_logo_url}
                    alt={systemSettings.system_name}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Store className="w-9 h-9 text-[#E5BD67]" />
                )}
              </div>

              <div className="flex-1 space-y-2 text-center sm:text-right">
                <div className="text-sm font-bold text-[#132238]">صورة النظام والمحادثة الجماعية</div>
                <p className="text-xs text-slate-600 leading-relaxed flex items-start gap-1.5 justify-center sm:justify-start">
                  <MessageSquare className="w-3.5 h-3.5 text-[#C89B3C] shrink-0 mt-0.5" />
                  <span>
                    هذه الصورة مرتبطة تلقائياً بصورة المحادثة الجماعية لطاقم البازار، ومقفلة للصلاحيات بحيث لا يمكن لأي
                    بائع أو مستخدم آخر تغييرها.
                  </span>
                </p>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void handleSelectLogo(e.target.files?.[0]);
                e.target.value = '';
              }}
            />

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={logoBusy}
                onClick={() => fileInputRef.current?.click()}
                className="flex-1 min-w-[11rem] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                <span>{logoBusy ? 'جاري الحفظ...' : systemSettings.system_logo_url ? 'تغيير صورة النظام' : 'اختيار صورة للنظام'}</span>
              </button>

              {systemSettings.system_logo_url && (
                <button
                  type="button"
                  disabled={logoBusy}
                  onClick={() => void handleDeleteLogo()}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>إزالة الصورة</span>
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Full System Factory Reset (Admin Only) */}
        <section className="bg-white border border-red-200 rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-red-100">
            <div>
              <h2 className="text-base font-bold text-red-800">تصفير وإعادة ضبط النظام بالكامل</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                إعادة النظام كأنه جديد تماماً من الصفر لاستقبال أول تسجيل مدير للنظام.
              </p>
            </div>
            <ShieldAlert className="w-5 h-5 text-red-600 shrink-0" />
          </div>

          <div className="bg-red-50/70 border border-red-200 rounded-lg p-3.5 text-xs text-red-900 space-y-2 leading-relaxed">
            <div className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              <span>تنبيه هام قبل المتابعة:</span>
            </div>
            <ul className="list-disc list-inside space-y-1 text-red-800">
              <li>سيتم مسح جميع الحسابات والمستخدمين (بما فيها حسابك الحالي).</li>
              <li>سيتم مسح جميع الأصناف والمخزون والفواتير والمرتجعات والهالك والجرد والموردين.</li>
              <li>سيتم مسح جميع الملاحظات والمحادثات والمصروفات وصورة واسم النظام المخصصين.</li>
              <li>سيتم تحويلك مباشرة إلى شاشة البداية لإنشاء حساب مدير جديد من الصفر.</li>
            </ul>
          </div>

          {!showResetConfirm ? (
            <button
              type="button"
              onClick={() => {
                setResetError(null);
                setResetPassword('');
                setResetAck(false);
                setShowResetConfirm(true);
              }}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>تصفير النظام بالكامل</span>
            </button>
          ) : (
            <form onSubmit={handleExecuteFactoryReset} className="bg-[#FAF8F3] border border-red-300 rounded-xl p-4 space-y-4">
              <div className="text-xs font-bold text-red-800">تأكيد نهائي لإعادة ضبط قاعدة البيانات بالكامل</div>

              {resetError && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-lg text-xs">
                  {resetError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1.5">
                  أدخل كلمة مرور حسابك الحالية للتأكيد
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    value={resetPassword}
                    onChange={(e) => setResetPassword(e.target.value)}
                    placeholder="كلمة المرور الحالية"
                    dir="ltr"
                    className="w-full pr-10 pl-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-sm text-right focus:outline-none focus:border-red-600"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2 text-xs text-[#132238] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={resetAck}
                  onChange={(e) => setResetAck(e.target.checked)}
                  className="mt-0.5 accent-red-600 cursor-pointer"
                />
                <span>أؤكد رغبتي في مسح جميع البيانات والحسابات وإعادة تشغيل النظام من الصفر نهائياً.</span>
              </label>

              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="submit"
                  disabled={resetBusy}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <RotateCcw className={`w-4 h-4 ${resetBusy ? 'animate-spin' : ''}`} />
                  <span>{resetBusy ? 'جاري التصفير...' : 'تأكيد تصفير النظام الآن'}</span>
                </button>
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={() => {
                    setShowResetConfirm(false);
                    setResetPassword('');
                    setResetAck(false);
                    setResetError(null);
                  }}
                  className="px-4 py-2.5 rounded-lg border border-[#D8D3C8] bg-white hover:bg-slate-50 text-[#132238] text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  );
};
