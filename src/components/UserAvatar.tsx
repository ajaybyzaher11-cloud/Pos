import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, Move, RotateCw, Trash2, Users, X, ZoomIn, ZoomOut } from 'lucide-react';
import { apiFetch, getAuthToken } from '../api.ts';
import { getUserRoleDisplay, type ChatAvatarSettings, type PublicUser } from '../types.ts';

export function buildAvatarSrc(avatarUrl: string | null | undefined): string | null {
  if (!avatarUrl) return null;
  if (avatarUrl.startsWith('/api/system/logo/')) {
    return avatarUrl;
  }
  const token = getAuthToken();
  if (!token) return avatarUrl;
  return `${avatarUrl}?token=${encodeURIComponent(token)}`;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '؟';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md' | 'lg' | 'xl', string> = {
  xs: 'w-6 h-6 text-[10px]',
  sm: 'w-8 h-8 text-xs',
  md: 'w-10 h-10 text-xs',
  lg: 'w-12 h-12 text-sm',
  xl: 'w-20 h-20 text-xl',
};

interface UserAvatarProps {
  name: string;
  avatarUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  hasChatAlert?: boolean;
  hasNoteAlert?: boolean;
  badgeCount?: number;
  isGroup?: boolean;
  className?: string;
  onClick?: () => void;
  title?: string;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({
  name,
  avatarUrl,
  size = 'md',
  hasChatAlert = false,
  hasNoteAlert = false,
  badgeCount = 0,
  isGroup = false,
  className = '',
  onClick,
  title,
}) => {
  const src = buildAvatarSrc(avatarUrl);
  const hasRing = hasChatAlert || hasNoteAlert;

  const ringClass =
    hasChatAlert && hasNoteAlert
      ? 'p-[2.5px] bg-gradient-to-tr from-emerald-500 via-[#C89B3C] to-emerald-400'
      : hasChatAlert
        ? 'p-[2.5px] bg-emerald-500'
        : hasNoteAlert
          ? 'p-[2.5px] bg-[#C89B3C]'
          : '';

  const badgeBg = hasChatAlert ? 'bg-emerald-600 text-white' : 'bg-[#C89B3C] text-[#132238]';

  const content = (
    <div className={`relative inline-flex items-center justify-center rounded-full shrink-0 ${ringClass} ${className}`}>
      <div
        className={`${SIZE_CLASSES[size]} rounded-full overflow-hidden flex items-center justify-center font-bold select-none ${
          hasRing ? 'ring-2 ring-white' : 'border border-[#E5E1D8]'
        } ${
          src
            ? 'bg-[#FAF8F3]'
            : 'bg-[#132238] text-[#E5BD67]'
        }`}
      >
        {src ? (
          <img src={src} alt={name} className="w-full h-full object-cover" />
        ) : isGroup ? (
          <Users className={size === 'xl' ? 'w-8 h-8' : size === 'sm' ? 'w-4 h-4' : 'w-5 h-5'} />
        ) : (
          <span>{getInitials(name)}</span>
        )}
      </div>

      {badgeCount > 0 && (
        <span
          className={`absolute -top-1 -left-1 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center font-mono-num border-2 border-white shadow-sm ${badgeBg}`}
        >
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      )}
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title}
        className="relative inline-flex items-center justify-center rounded-full cursor-pointer focus:outline-none"
      >
        {content}
      </button>
    );
  }

  return content;
};

const CROP_STAGE_SIZE = 272;
const CROP_DIAMETER = 232;
const OUTPUT_SIZE = 512;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3.5;

interface CropSource {
  objectUrl: string;
  mimeType: string;
  naturalWidth: number;
  naturalHeight: number;
}

function getRotatedDimensions(width: number, height: number, rotation: number) {
  const normalized = ((rotation % 360) + 360) % 360;
  if (normalized === 90 || normalized === 270) {
    return { rotW: height, rotH: width };
  }
  return { rotW: width, rotH: height };
}

function clampCropOffset(
  x: number,
  y: number,
  naturalWidth: number,
  naturalHeight: number,
  zoom: number,
  rotation: number,
): { x: number; y: number } {
  const { rotW, rotH } = getRotatedDimensions(naturalWidth, naturalHeight, rotation);
  if (rotW <= 0 || rotH <= 0) return { x: 0, y: 0 };
  const baseScale = Math.max(CROP_DIAMETER / rotW, CROP_DIAMETER / rotH);
  const scale = baseScale * zoom;
  const dispW = rotW * scale;
  const dispH = rotH * scale;
  const maxX = Math.max(0, (dispW - CROP_DIAMETER) / 2);
  const maxY = Math.max(0, (dispH - CROP_DIAMETER) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, x)),
    y: Math.max(-maxY, Math.min(maxY, y)),
  };
}

export type AvatarModalTarget = 'me' | 'group' | 'team';

interface AvatarSettingsModalProps {
  user: PublicUser;
  open: boolean;
  initialTarget?: AvatarModalTarget;
  chatSettings?: ChatAvatarSettings;
  onClose: () => void;
  onUpdated: (updatedUser: PublicUser) => Promise<void> | void;
  onChatSettingsUpdated?: (nextSettings: ChatAvatarSettings) => Promise<void> | void;
}

export const AvatarSettingsModal: React.FC<AvatarSettingsModalProps> = ({
  user,
  open,
  initialTarget = 'me',
  chatSettings,
  onClose,
  onUpdated,
  onChatSettingsUpdated,
}) => {
  const isAdmin = user.role === 'SUPER_ADMIN' || user.role === 'ADMIN';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cropStageRef = useRef<HTMLDivElement | null>(null);
  const imageElementRef = useRef<HTMLImageElement | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{ startDist: number; startZoom: number } | null>(null);

  const [activeTarget, setActiveTarget] = useState<AvatarModalTarget>(isAdmin ? initialTarget : 'me');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [cropSource, setCropSource] = useState<CropSource | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const resetCropState = useCallback(() => {
    setCropSource((prev) => {
      if (prev?.objectUrl) {
        URL.revokeObjectURL(prev.objectUrl);
      }
      return null;
    });
    imageElementRef.current = null;
    activePointersRef.current.clear();
    pinchStateRef.current = null;
    setZoom(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setIsDragging(false);
  }, []);

  useEffect(() => {
    if (open) {
      setActiveTarget(isAdmin ? initialTarget : 'me');
      setError(null);
    } else {
      resetCropState();
      setError(null);
    }
  }, [open, initialTarget, isAdmin, resetCropState]);

  useEffect(() => {
    return () => {
      if (cropSource?.objectUrl) {
        URL.revokeObjectURL(cropSource.objectUrl);
      }
    };
  }, [cropSource?.objectUrl]);

  useEffect(() => {
    if (!open || !cropSource) return;
    const stageEl = cropStageRef.current;
    if (!stageEl) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.12 : -0.12;
      setZoom((prevZoom) => {
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number((prevZoom + delta).toFixed(2))));
        setOffset((prevOffset) =>
          clampCropOffset(
            prevOffset.x,
            prevOffset.y,
            cropSource.naturalWidth,
            cropSource.naturalHeight,
            nextZoom,
            rotation,
          ),
        );
        return nextZoom;
      });
    };

    stageEl.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stageEl.removeEventListener('wheel', onWheel);
    };
  }, [open, cropSource, rotation]);

  if (!open) return null;

  const handleSelectFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);

    if (!file.type.startsWith('image/')) {
      setError('يرجى اختيار ملف صورة صالح (JPG أو PNG أو WebP).');
      return;
    }

    if (file.size > 20 * 1024 * 1024) {
      setError('حجم الصورة الأصلية كبير جداً (الحد الأقصى قبل القص 20 ميجابايت).');
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const natW = img.naturalWidth || 0;
      const natH = img.naturalHeight || 0;
      if (natW < 10 || natH < 10) {
        URL.revokeObjectURL(objectUrl);
        setError('تعذر قراءة أبعاد الصورة، يرجى اختيار صورة أخرى.');
        return;
      }

      imageElementRef.current = img;

      // Default to slightly framing upper-center on tall portraits so faces stay centered
      const initialZoom = 1;
      const baseScale = Math.max(CROP_DIAMETER / natW, CROP_DIAMETER / natH);
      const dispH = natH * baseScale * initialZoom;
      const maxY = Math.max(0, (dispH - CROP_DIAMETER) / 2);
      const initialOffsetY = natH > natW * 1.15 ? maxY * 0.35 : 0;

      setCropSource((prev) => {
        if (prev?.objectUrl) {
          URL.revokeObjectURL(prev.objectUrl);
        }
        return {
          objectUrl,
          mimeType: file.type,
          naturalWidth: natW,
          naturalHeight: natH,
        };
      });
      setZoom(initialZoom);
      setRotation(0);
      setOffset({ x: 0, y: initialOffsetY });
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setError('تعذر فتح هذه الصورة، يرجى اختيار صورة بصيغة JPG أو PNG أو WebP.');
    };

    img.src = objectUrl;
  };

  const applyZoom = (nextZoomRaw: number) => {
    if (!cropSource) return;
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextZoomRaw.toFixed(2))));
    setZoom(nextZoom);
    setOffset((prev) =>
      clampCropOffset(prev.x, prev.y, cropSource.naturalWidth, cropSource.naturalHeight, nextZoom, rotation),
    );
  };

  const handleRotate = () => {
    if (!cropSource) return;
    const nextRotation = (rotation + 90) % 360;
    setRotation(nextRotation);
    setOffset((prev) =>
      clampCropOffset(prev.x, prev.y, cropSource.naturalWidth, cropSource.naturalHeight, zoom, nextRotation),
    );
  };

  const handleResetView = () => {
    if (!cropSource) return;
    const { rotW, rotH } = getRotatedDimensions(cropSource.naturalWidth, cropSource.naturalHeight, rotation);
    const baseScale = Math.max(CROP_DIAMETER / rotW, CROP_DIAMETER / rotH);
    const maxY = Math.max(0, (rotH * baseScale - CROP_DIAMETER) / 2);
    setZoom(1);
    setOffset({ x: 0, y: rotH > rotW * 1.15 ? maxY * 0.35 : 0 });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropSource) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 1) {
      setIsDragging(true);
      pinchStateRef.current = null;
    } else if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStateRef.current = { startDist: Math.max(1, dist), startZoom: zoom };
      setIsDragging(false);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropSource) return;
    const prevPt = activePointersRef.current.get(e.pointerId);
    if (!prevPt) return;

    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 1) {
      const dx = e.clientX - prevPt.x;
      const dy = e.clientY - prevPt.y;
      setOffset((prev) =>
        clampCropOffset(
          prev.x + dx,
          prev.y + dy,
          cropSource.naturalWidth,
          cropSource.naturalHeight,
          zoom,
          rotation,
        ),
      );
    } else if (activePointersRef.current.size === 2 && pinchStateRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const ratio = dist / pinchStateRef.current.startDist;
      applyZoom(pinchStateRef.current.startZoom * ratio);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      setIsDragging(false);
    }
  };

  const handleSaveCropped = async () => {
    if (!cropSource || !imageElementRef.current) return;
    setError(null);
    setBusy(true);

    try {
      const img = imageElementRef.current;
      const { rotW, rotH } = getRotatedDimensions(cropSource.naturalWidth, cropSource.naturalHeight, rotation);
      const baseScale = Math.max(CROP_DIAMETER / rotW, CROP_DIAMETER / rotH);
      const scale = baseScale * zoom;
      const exportFactor = OUTPUT_SIZE / CROP_DIAMETER;

      const canvas = document.createElement('canvas');
      canvas.width = OUTPUT_SIZE;
      canvas.height = OUTPUT_SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('تعذر تهيئة أداة قص الصورة');
      }

      const outputMime = cropSource.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
      if (outputMime === 'image/jpeg') {
        ctx.fillStyle = '#FAF8F3';
        ctx.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      ctx.save();
      ctx.translate(OUTPUT_SIZE / 2 + offset.x * exportFactor, OUTPUT_SIZE / 2 + offset.y * exportFactor);
      ctx.rotate((rotation * Math.PI) / 180);
      const drawW = cropSource.naturalWidth * scale * exportFactor;
      const drawH = cropSource.naturalHeight * scale * exportFactor;
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (result) => {
            if (result) resolve(result);
            else reject(new Error('تعذر حفظ الصورة المقصوصة'));
          },
          outputMime,
          0.92,
        );
      });

      const ext = outputMime === 'image/png' ? 'png' : 'jpg';
      const fd = new FormData();
      fd.append('avatar', blob, `avatar.${ext}`);

      if (activeTarget === 'me') {
        const res = await apiFetch<{ user: PublicUser }>('/api/users/me/avatar', {
          method: 'POST',
          body: fd,
        });
        await onUpdated(res.user);
      } else {
        const res = await apiFetch<ChatAvatarSettings>(
          `/api/chat/settings/avatar?kind=${encodeURIComponent(activeTarget)}`,
          {
            method: 'POST',
            body: fd,
          }
        );
        if (onChatSettingsUpdated) {
          await onChatSettingsUpdated(res);
        }
      }

      resetCropState();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر رفع الصورة');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    setError(null);
    setBusy(true);
    try {
      if (activeTarget === 'me') {
        const res = await apiFetch<{ user: PublicUser }>('/api/users/me/avatar', {
          method: 'DELETE',
        });
        await onUpdated(res.user);
      } else {
        const res = await apiFetch<ChatAvatarSettings>(
          `/api/chat/settings/avatar?kind=${encodeURIComponent(activeTarget)}`,
          {
            method: 'DELETE',
          }
        );
        if (onChatSettingsUpdated) {
          await onChatSettingsUpdated(res);
        }
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الصورة');
    } finally {
      setBusy(false);
    }
  };

  // Compute preview scale for the crop stage
  let previewImgWidth = 0;
  let previewImgHeight = 0;
  if (cropSource) {
    const { rotW, rotH } = getRotatedDimensions(cropSource.naturalWidth, cropSource.naturalHeight, rotation);
    const baseScale = Math.max(CROP_DIAMETER / rotW, CROP_DIAMETER / rotH);
    const scale = baseScale * zoom;
    previewImgWidth = cropSource.naturalWidth * scale;
    previewImgHeight = cropSource.naturalHeight * scale;
  }

  const targetMeta =
    activeTarget === 'group'
      ? {
          title: 'صورة المجموعة العامة والنظام',
          cropTitle: 'تحديد وقص صورة المجموعة والنظام',
          name: 'المجموعة العامة',
          subtitle: 'مربوطة بصورة النظام وتظهر لجميع أعضاء البازار (للإدارة فقط)',
          avatarUrl: chatSettings?.group_avatar_url ?? null,
          isGroup: true,
          selectLabel: chatSettings?.group_avatar_url ? 'تغيير صورة المجموعة والنظام' : 'اختيار صورة للمجموعة والنظام',
        }
      : activeTarget === 'team'
        ? {
            title: 'صورة طاقم البازار والنظام',
            cropTitle: 'تحديد وقص صورة طاقم البازار والنظام',
            name: 'طاقم البازار',
            subtitle: 'مربوطة بصورة النظام وتظهر في رأس قائمة طاقم البازار (للإدارة فقط)',
            avatarUrl: chatSettings?.team_avatar_url ?? null,
            isGroup: true,
            selectLabel: chatSettings?.team_avatar_url ? 'تغيير صورة الطاقم والنظام' : 'اختيار صورة للطاقم والنظام',
          }
        : {
            title: 'صورة الحساب الشخصي',
            cropTitle: 'تحديد وقص صورة الحساب',
            name: user.name,
            subtitle: getUserRoleDisplay(user),
            avatarUrl: user.avatar_url ?? null,
            isGroup: false,
            selectLabel: user.avatar_url ? 'تغيير وتحديد صورة الحساب' : 'اختيار وتحديد صورة للحساب',
          };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/55 flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="bg-white border border-[#E5E1D8] rounded-2xl max-w-md w-full p-4 sm:p-5 space-y-4 shadow-xl my-auto max-h-[92dvh] overflow-y-auto overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#132238]">
            {cropSource ? targetMeta.cropTitle : targetMeta.title}
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-[#132238] cursor-pointer disabled:opacity-40"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Admin Switcher: Personal Avatar | General Group | Bazaar Staff */}
        {isAdmin && !cropSource && (
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8]">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setActiveTarget('me');
                setError(null);
              }}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                activeTarget === 'me'
                  ? 'bg-[#132238] text-white'
                  : 'text-[#132238] hover:bg-white'
              }`}
            >
              حسابي
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setActiveTarget('group');
                setError(null);
              }}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                activeTarget === 'group'
                  ? 'bg-[#132238] text-white'
                  : 'text-[#132238] hover:bg-white'
              }`}
            >
              المجموعة العامة
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setActiveTarget('team');
                setError(null);
              }}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                activeTarget === 'team'
                  ? 'bg-[#132238] text-white'
                  : 'text-[#132238] hover:bg-white'
              }`}
            >
              طاقم البازار
            </button>
          </div>
        )}

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-lg text-xs">{error}</div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            handleSelectFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        {cropSource ? (
          <div className="space-y-4">
            <p className="text-xs text-slate-600 flex items-center justify-center gap-1.5 text-center">
              <Move className="w-3.5 h-3.5 text-[#C89B3C] shrink-0" />
              <span>اسحب الصورة وضبط التكبير بحيث يظهر الجزء المطلوب بوضوح داخل الدائرة</span>
            </p>

            {/* Interactive Circular Cropper Stage */}
            <div className="flex justify-center">
              <div
                ref={cropStageRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                style={{ width: CROP_STAGE_SIZE, height: CROP_STAGE_SIZE }}
                className={`relative rounded-2xl overflow-hidden bg-slate-900 select-none touch-none border border-[#E5E1D8] ${
                  isDragging ? 'cursor-grabbing' : 'cursor-grab'
                }`}
              >
                <img
                  src={cropSource.objectUrl}
                  alt="معاينة قص الصورة"
                  draggable={false}
                  style={{
                    width: previewImgWidth,
                    height: previewImgHeight,
                    maxWidth: 'none',
                    maxHeight: 'none',
                    left: '50%',
                    top: '50%',
                    transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px)) rotate(${rotation}deg)`,
                  }}
                  className="absolute pointer-events-none select-none"
                />

                {/* Circular Spotlight Mask */}
                <div
                  style={{
                    width: CROP_DIAMETER,
                    height: CROP_DIAMETER,
                    boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.7)',
                  }}
                  className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#E5BD67] pointer-events-none"
                >
                  {/* Subtle crosshairs for quick centering */}
                  <div className="absolute inset-x-4 top-1/2 h-px bg-white/20" />
                  <div className="absolute inset-y-4 left-1/2 w-px bg-white/20" />
                </div>
              </div>
            </div>

            {/* Zoom & Rotation Controls */}
            <div className="bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl p-3 space-y-2.5">
              <div className="flex items-center gap-2.5" dir="ltr">
                <button
                  type="button"
                  disabled={busy || zoom <= MIN_ZOOM}
                  onClick={() => applyZoom(zoom - 0.15)}
                  className="p-2 rounded-lg border border-[#E5E1D8] bg-white text-[#132238] hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  aria-label="تصغير"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>

                <input
                  type="range"
                  min={MIN_ZOOM}
                  max={MAX_ZOOM}
                  step={0.02}
                  value={zoom}
                  disabled={busy}
                  onChange={(e) => applyZoom(Number(e.target.value))}
                  aria-label="مستوى التكبير"
                  className="flex-1 accent-[#132238] cursor-pointer"
                />

                <button
                  type="button"
                  disabled={busy || zoom >= MAX_ZOOM}
                  onClick={() => applyZoom(zoom + 0.15)}
                  className="p-2 rounded-lg border border-[#E5E1D8] bg-white text-[#132238] hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  aria-label="تكبير"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRotate}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5E1D8] bg-white hover:bg-slate-50 text-xs font-bold text-[#132238] disabled:opacity-40 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5 text-[#C89B3C]" />
                  <span>تدوير 90°</span>
                </button>

                <span className="text-[11px] font-mono-num text-slate-500">
                  {Math.round(zoom * 100)}%
                </span>

                <button
                  type="button"
                  disabled={busy}
                  onClick={handleResetView}
                  className="px-3 py-1.5 rounded-lg border border-[#E5E1D8] bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 disabled:opacity-40 cursor-pointer"
                >
                  إعادة ضبط
                </button>
              </div>
            </div>

            {/* Save / Pick Another / Cancel */}
            <div className="space-y-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveCropped()}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-[#132238] hover:bg-[#1C3150] text-white rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                <Check className="w-4 h-4 text-[#E5BD67]" />
                <span>{busy ? 'جاري قص وحفظ الصورة...' : 'حفظ الصورة المقصوصة'}</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="py-2 px-3 border border-[#E5E1D8] bg-white hover:bg-[#FAF8F3] text-[#132238] rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  صورة أخرى
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={resetCropState}
                  className="py-2 px-3 border border-[#E5E1D8] bg-slate-50 hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  رجوع
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center gap-3 py-2">
              <UserAvatar
                name={targetMeta.name}
                avatarUrl={targetMeta.avatarUrl}
                isGroup={targetMeta.isGroup}
                size="xl"
              />
              <div className="text-center">
                <div className="text-sm font-bold text-[#132238]">{targetMeta.name}</div>
                <div className="text-xs text-slate-500">{targetMeta.subtitle}</div>
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-[#132238] hover:bg-[#1C3150] text-white rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                <Camera className="w-4 h-4 text-[#E5BD67]" />
                <span>{busy ? 'جاري الحفظ...' : targetMeta.selectLabel}</span>
              </button>

              {targetMeta.avatarUrl && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRemove()}
                  className="w-full flex items-center justify-center gap-2 py-2 px-4 border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>حذف الصورة الحالية</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
