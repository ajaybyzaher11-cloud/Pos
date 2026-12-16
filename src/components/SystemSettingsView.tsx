import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Crop,
  Lock,
  MessageSquare,
  RotateCcw,
  Save,
  ShieldAlert,
  Store,
  Trash2,
  Users,
} from 'lucide-react';
import { apiFetch } from '../api.ts';
import type { ChatAvatarSettings, SystemSettings } from '../types.ts';
import { buildAppIconVariants, buildBadgeBlobFromUrl } from '../utils/logoBadge.ts';
import { cacheLogoDataUrlFromBlob, clearCachedLogoDataUrl } from '../utils/branding.ts';
import { ImageCropperModal } from './ImageCropperModal.tsx';
import { UserAvatar } from './UserAvatar.tsx';

interface SystemSettingsViewProps {
  systemSettings: SystemSettings;
  onSettingsUpdated: (next: SystemSettings) => Promise<void> | void;
  onFactoryResetComplete: () => Promise<void> | void;
}

type BrandingTarget = 'logo' | 'group' | 'team';

interface CropRequestState {
  target: BrandingTarget;
  file: File | null;
  url: string | null;
}

const TARGET_LABELS: Record<BrandingTarget, string> = {
  logo: 'تحديد وقص صورة التطبيق',
  group: 'تحديد وقص صورة المجموعة العامة',
  team: 'تحديد وقص صورة طاقم البازار',
};

export const SystemSettingsView: React.FC<SystemSettingsViewProps> = ({
  systemSettings,
  onSettingsUpdated,
  onFactoryResetComplete,
}) => {
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const groupInputRef = useRef<HTMLInputElement | null>(null);
  const teamInputRef = useRef<HTMLInputElement | null>(null);

  const [systemName, setSystemName] = useState(systemSettings.system_name || 'بازار كليوباترا');

  useEffect(() => {
    setSystemName(systemSettings.system_name || 'بازار كليوباترا');
  }, [systemSettings.system_name]);

  const autoBadgeSyncRef = useRef<string | null>(null);
  useEffect(() => {
    const logoUrl = systemSettings.system_logo_url;
    if (!logoUrl || systemSettings.system_logo_badge_url) return;
    if (autoBadgeSyncRef.current === logoUrl) return;
    autoBadgeSyncRef.current = logoUrl;
    void (async () => {
      try {
        const badgeBlob = await buildBadgeBlobFromUrl(logoUrl);
        if (!badgeBlob) return;
        const fd = new FormData();
        fd.append('logo_badge', badgeBlob, 'system-logo-badge.png');
        fd.append('for_logo_url', logoUrl);
        const updated = await apiFetch<SystemSettings>('/api/system/settings/logo-badge', {
          method: 'POST',
          body: fd,
        });
        await onSettingsUpdated(updated);
      } catch {
        // ignore silent background sync failure
      }
    })();
  }, [systemSettings.system_logo_url, systemSettings.system_logo_badge_url, onSettingsUpdated]);

  const [savingName, setSavingName] = useState(false);
  const [busyTarget, setBusyTarget] = useState<BrandingTarget | null>(null);
  const [syncLogoWithGroups, setSyncLogoWithGroups] = useState(true);
  const [cropRequest, setCropRequest] = useState<CropRequestState | null>(null);
  const [cropError, setCropError] = useState<string | null>(null);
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
      setBrandingMsg('تم تحديث اسم التطبيق بنجاح.');
    } catch (err) {
      setBrandingError(err instanceof Error ? err.message : 'تعذر حفظ اسم النظام');
    } finally {
      setSavingName(false);
    }
  };

  const openCropperWithFile = (target: BrandingTarget, file: File | undefined) => {
    if (!file) return;
    setBrandingMsg(null);
    setBrandingError(null);
    setCropError(null);

    if (!file.type.startsWith('image/')) {
      setBrandingError('يرجى اختيار ملف صورة صالح.');
      return;
    }

    setCropRequest({ target, file, url: null });
  };

  const openCropperWithExisting = (target: BrandingTarget, existingUrl: string | null) => {
    if (!existingUrl) return;
    setBrandingMsg(null);
    setBrandingError(null);
    setCropError(null);
    setCropRequest({ target, file: null, url: existingUrl });
  };

  const handleSaveCroppedImage = async (blob: Blob, ext: 'png' | 'jpg') => {
    if (!cropRequest) return;
    const { target } = cropRequest;

    setCropError(null);
    setBrandingError(null);
    setBrandingMsg(null);
    setBusyTarget(target);

    try {
      const fd = new FormData();
      if (target === 'logo') {
        fd.append('logo', blob, `system-logo.${ext}`);
        try {
          const { icon192, iconMaskable, iconBadge } = await buildAppIconVariants(blob);
          fd.append('logo_192', icon192, 'system-logo-192.png');
          fd.append('logo_maskable', iconMaskable, 'system-logo-maskable.png');
          if (iconBadge) {
            fd.append('logo_badge', iconBadge, 'system-logo-badge.png');
          }
        } catch {
          // fallback to single 512x512 upload if offscreen canvas resize is unavailable
        }
        const updated = await apiFetch<SystemSettings>(
          `/api/system/settings/logo?sync_groups=${syncLogoWithGroups ? 'true' : 'false'}`,
          {
            method: 'POST',
            body: fd,
          }
        );
        if (updated.system_logo_url) {
          await cacheLogoDataUrlFromBlob(updated.system_logo_url, blob);
        }
        await onSettingsUpdated(updated);
        setBrandingMsg(
          syncLogoWithGroups
            ? 'تم قص وحفظ صورة التطبيق وتحديث صور مجموعات الدردشة بها بنجاح.'
            : 'تم قص وحفظ صورة التطبيق بنجاح.'
        );
      } else {
        fd.append('avatar', blob, `${target}-avatar.${ext}`);
        const res = await apiFetch<ChatAvatarSettings>(
          `/api/chat/settings/avatar?kind=${encodeURIComponent(target)}`,
          {
            method: 'POST',
            body: fd,
          }
        );
        await onSettingsUpdated({
          ...systemSettings,
          group_avatar_url: res.group_avatar_url,
          team_avatar_url: res.team_avatar_url,
        });
        setBrandingMsg(
          target === 'group'
            ? 'تم قص وحفظ صورة المجموعة العامة بنجاح.'
            : 'تم قص وحفظ صورة طاقم البازار بنجاح.'
        );
      }
      setCropRequest(null);
    } catch (err) {
      setCropError(err instanceof Error ? err.message : 'تعذر رفع الصورة');
    } finally {
      setBusyTarget(null);
    }
  };

  const handleDeleteTargetImage = async (target: BrandingTarget) => {
    setBrandingMsg(null);
    setBrandingError(null);
    setBusyTarget(target);
    try {
      if (target === 'logo') {
        const updated = await apiFetch<SystemSettings>('/api/system/settings/logo?sync_groups=false', {
          method: 'DELETE',
        });
        clearCachedLogoDataUrl();
        await onSettingsUpdated(updated);
        setBrandingMsg('تمت إزالة صورة التطبيق.');
      } else {
        const res = await apiFetch<ChatAvatarSettings>(
          `/api/chat/settings/avatar?kind=${encodeURIComponent(target)}`,
          {
            method: 'DELETE',
          }
        );
        await onSettingsUpdated({
          ...systemSettings,
          group_avatar_url: res.group_avatar_url,
          team_avatar_url: res.team_avatar_url,
        });
        setBrandingMsg(
          target === 'group'
            ? 'تمت إزالة صورة المجموعة العامة.'
            : 'تمت إزالة صورة طاقم البازار.'
        );
      }
    } catch (err) {
      setBrandingError(err instanceof Error ? err.message : 'تعذر إزالة الصورة');
    } finally {
      setBusyTarget(null);
    }
  };

  const handleRegenerateBadge = async () => {
    if (!systemSettings.system_logo_url) return;
    setBrandingMsg(null);
    setBrandingError(null);
    setBusyTarget('logo');
    try {
      const badgeBlob = await buildBadgeBlobFromUrl(systemSettings.system_logo_url);
      if (!badgeBlob) {
        setBrandingError('تعذر استخلاص رمز أحادي اللون من هذه الصورة؛ جرّب قص الشعار مع خلفية موحدة.');
        return;
      }
      const fd = new FormData();
      fd.append('logo_badge', badgeBlob, 'system-logo-badge.png');
      fd.append('for_logo_url', systemSettings.system_logo_url);
      const updated = await apiFetch<SystemSettings>('/api/system/settings/logo-badge', {
        method: 'POST',
        body: fd,
      });
      await onSettingsUpdated(updated);
      setBrandingMsg('تم تحديث شارة شعار التطبيق للإشعارات وشريط الحالة بنجاح.');
    } catch (err) {
      setBrandingError(err instanceof Error ? err.message : 'تعذر تحديث شارة الإشعارات');
    } finally {
      setBusyTarget(null);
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

  const anyBrandingBusy = busyTarget !== null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#132238]">إعدادات التطبيق والنظام</h1>
          <p className="text-xs text-slate-600 mt-1">
            التحكم في اسم وشعار التطبيق وصور مجموعات الدردشة مع إمكانية القص والتحديد بدقة، وإعادة ضبط النظام (للإدارة فقط).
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

      {/* Hidden File Inputs */}
      <input
        ref={logoInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          openCropperWithFile('logo', e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={groupInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          openCropperWithFile('group', e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <input
        ref={teamInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          openCropperWithFile('team', e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* App Identity & Logo */}
        <section className="bg-white border border-[#E5E1D8] rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F0EDE6]">
            <div>
              <h2 className="text-base font-bold text-[#132238]">اسم وصورة التطبيق</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                يظهر الاسم والصورة في القائمة الجانبية وشاشة الدخول والإشعارات.
              </p>
            </div>
            <Store className="w-5 h-5 text-[#C89B3C] shrink-0" />
          </div>

          <form onSubmit={handleSaveName} className="space-y-3">
            <label className="block text-xs font-bold text-[#132238]">اسم التطبيق / البازار</label>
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

              <div className="flex-1 space-y-1.5 text-center sm:text-right">
                <div className="text-sm font-bold text-[#132238]">صورة / شعار التطبيق</div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  ارفع صورة للتطبيق مع إمكانية القص والتكبير والتدوير لتحديد الجزء المطلوب بوضوح.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={anyBrandingBusy}
                onClick={() => logoInputRef.current?.click()}
                className="flex-1 min-w-[10rem] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                <span>
                  {busyTarget === 'logo'
                    ? 'جاري الحفظ...'
                    : systemSettings.system_logo_url
                      ? 'رفع وقص صورة جديدة'
                      : 'اختيار وقص صورة للتطبيق'}
                </span>
              </button>

              {systemSettings.system_logo_url && (
                <>
                  <button
                    type="button"
                    disabled={anyBrandingBusy}
                    onClick={() => openCropperWithExisting('logo', systemSettings.system_logo_url)}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-[#D8D3C8] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-[#132238] text-xs font-bold disabled:opacity-50 cursor-pointer"
                  >
                    <Crop className="w-4 h-4 text-[#C89B3C]" />
                    <span>تعديل القص</span>
                  </button>

                  <button
                    type="button"
                    disabled={anyBrandingBusy}
                    onClick={() => void handleDeleteTargetImage('logo')}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>إزالة</span>
                  </button>
                </>
              )}
            </div>

            {systemSettings.system_logo_url && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-[#E5E1D8] bg-[#FAF8F3] px-3 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-[#132238] flex items-center justify-center shrink-0 overflow-hidden border border-[#C89B3C]/40">
                    {systemSettings.system_logo_badge_url ? (
                      <img
                        src={systemSettings.system_logo_badge_url}
                        alt="شارة الإشعارات"
                        className="w-5 h-5 object-contain"
                      />
                    ) : (
                      <Store className="w-4 h-4 text-white/80" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] font-bold text-[#132238]">
                      شارة شريط الحالة وأعلى الإشعار
                    </div>
                    <div className="text-[10px] text-slate-600 truncate">
                      {systemSettings.system_logo_badge_url
                        ? 'مفعّلة ومستخلصة من شعار التطبيق الحالي'
                        : 'لم تُحفظ الشارة بعد — اضغط تحديث لتجهيزها فوراً'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={anyBrandingBusy}
                  onClick={() => void handleRegenerateBadge()}
                  className="shrink-0 px-2.5 py-1.5 rounded-md border border-[#D8D3C8] bg-white hover:bg-[#F3EFE6] text-[11px] font-bold text-[#132238] disabled:opacity-50 cursor-pointer"
                >
                  تحديث الشارة
                </button>
              </div>
            )}

            <p className="text-[11px] text-slate-500 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg px-3 py-2 leading-relaxed">
              تُحدَّث بيانات التطبيق في المتصفح وملف التثبيت تلقائياً؛ وإذا كان التطبيق مثبتاً مسبقاً على شاشة الهاتف وبقي بالاسم أو الأيقونة القديمة أو شارة شريط الحالة القديمة بسبب ذاكرة الهاتف، أزِل التطبيق المثبت ثم أعد تثبيته بعد ظهور الشارة هنا لتظهر بشعار التطبيق فوراً.
            </p>
          </div>
        </section>

        {/* Chat Groups Avatars (Admin Only) */}
        <section className="bg-white border border-[#E5E1D8] rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F0EDE6]">
            <div>
              <h2 className="text-base font-bold text-[#132238]">صور مجموعات الدردشة</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                تحكم الإدارة في صور المجموعات الجماعية مع أداة القص والتحديد (مقفلة لغير الإدارة).
              </p>
            </div>
            <MessageSquare className="w-5 h-5 text-[#C89B3C] shrink-0" />
          </div>

          <div className="space-y-4">
            {/* General Group Chat */}
            <div className="border border-[#E5E1D8] bg-[#FAF8F3]/60 rounded-xl p-4 space-y-3">
              <div className="flex items-center gap-3.5">
                <UserAvatar
                  name="المجموعة العامة"
                  avatarUrl={systemSettings.group_avatar_url}
                  isGroup
                  size="lg"
                />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-bold text-[#132238]">المجموعة العامة</div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    تظهر في المحادثة الجماعية العامة لجميع أعضاء البازار.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={anyBrandingBusy}
                  onClick={() => groupInputRef.current?.click()}
                  className="flex-1 min-w-[9rem] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5 text-[#E5BD67]" />
                  <span>
                    {busyTarget === 'group'
                      ? 'جاري الحفظ...'
                      : systemSettings.group_avatar_url
                        ? 'تغيير وقص الصورة'
                        : 'اختيار وقص صورة'}
                  </span>
                </button>

                {systemSettings.group_avatar_url && (
                  <>
                    <button
                      type="button"
                      disabled={anyBrandingBusy}
                      onClick={() => openCropperWithExisting('group', systemSettings.group_avatar_url)}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#D8D3C8] bg-white hover:bg-slate-50 text-[#132238] text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                      <Crop className="w-3.5 h-3.5 text-[#C89B3C]" />
                      <span>قص الحالية</span>
                    </button>

                    <button
                      type="button"
                      disabled={anyBrandingBusy}
                      onClick={() => void handleDeleteTargetImage('group')}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>إزالة</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Bazaar Staff Group */}
            <div className="border border-[#E5E1D8] bg-[#FAF8F3]/60 rounded-xl p-4 space-y-3">
              <div className="flex items-center gap-3.5">
                <UserAvatar
                  name="طاقم البازار"
                  avatarUrl={systemSettings.team_avatar_url}
                  isGroup
                  size="lg"
                />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-bold text-[#132238] flex items-center gap-1.5">
                    <span>طاقم البازار</span>
                    <Users className="w-3.5 h-3.5 text-[#C89B3C]" />
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    تظهر في رأس قائمة طاقم البازار وسجل المحادثات.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={anyBrandingBusy}
                  onClick={() => teamInputRef.current?.click()}
                  className="flex-1 min-w-[9rem] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5 text-[#E5BD67]" />
                  <span>
                    {busyTarget === 'team'
                      ? 'جاري الحفظ...'
                      : systemSettings.team_avatar_url
                        ? 'تغيير وقص الصورة'
                        : 'اختيار وقص صورة'}
                  </span>
                </button>

                {systemSettings.team_avatar_url && (
                  <>
                    <button
                      type="button"
                      disabled={anyBrandingBusy}
                      onClick={() => openCropperWithExisting('team', systemSettings.team_avatar_url)}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#D8D3C8] bg-white hover:bg-slate-50 text-[#132238] text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                      <Crop className="w-3.5 h-3.5 text-[#C89B3C]" />
                      <span>قص الحالية</span>
                    </button>

                    <button
                      type="button"
                      disabled={anyBrandingBusy}
                      onClick={() => void handleDeleteTargetImage('team')}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>إزالة</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>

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
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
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

      <ImageCropperModal
        open={Boolean(cropRequest)}
        title={cropRequest ? TARGET_LABELS[cropRequest.target] : ''}
        shape={cropRequest?.target === 'logo' ? 'rounded' : 'circle'}
        initialFile={cropRequest?.file ?? null}
        initialUrl={cropRequest?.url ?? null}
        jpegBackground={cropRequest?.target === 'logo' ? '#FFFFFF' : '#FAF8F3'}
        forcePng={cropRequest?.target === 'logo'}
        busy={anyBrandingBusy}
        externalError={cropError}
        extraControls={
          cropRequest?.target === 'logo' ? (
            <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] text-xs text-[#132238] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={syncLogoWithGroups}
                disabled={anyBrandingBusy}
                onChange={(e) => setSyncLogoWithGroups(e.target.checked)}
                className="accent-[#132238] cursor-pointer"
              />
              <span className="font-semibold">تطبيق نفس الصورة تلقائياً على مجموعات الدردشة أيضاً</span>
            </label>
          ) : undefined
        }
        onClose={() => {
          if (!anyBrandingBusy) {
            setCropRequest(null);
            setCropError(null);
          }
        }}
        onSaveCropped={handleSaveCroppedImage}
      />
    </div>
  );
};
