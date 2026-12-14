import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ImagePlus, Move, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';

const CROP_STAGE_SIZE = 280;
const CROP_DIAMETER = 236;
const OUTPUT_SIZE = 512;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3.5;

export interface CropSourceInfo {
  objectUrl: string;
  isObjectUrl: boolean;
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

export interface ImageCropperModalProps {
  open: boolean;
  title: string;
  shape?: 'circle' | 'rounded';
  initialFile?: File | null;
  initialUrl?: string | null;
  jpegBackground?: string;
  forcePng?: boolean;
  busy?: boolean;
  externalError?: string | null;
  extraControls?: React.ReactNode;
  onClose: () => void;
  onSaveCropped: (blob: Blob, ext: 'png' | 'jpg') => Promise<void> | void;
}

export const ImageCropperModal: React.FC<ImageCropperModalProps> = ({
  open,
  title,
  shape = 'circle',
  initialFile = null,
  initialUrl = null,
  jpegBackground = '#FAF8F3',
  forcePng = false,
  busy = false,
  externalError = null,
  extraControls,
  onClose,
  onSaveCropped,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cropStageRef = useRef<HTMLDivElement | null>(null);
  const imageElementRef = useRef<HTMLImageElement | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{ startDist: number; startZoom: number } | null>(null);

  const [cropSource, setCropSource] = useState<CropSourceInfo | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);

  const clearCropSource = useCallback(() => {
    setCropSource((prev) => {
      if (prev?.isObjectUrl && prev.objectUrl) {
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
    setLocalError(null);
    setLoadingImage(false);
  }, []);

  const loadFromUrl = useCallback(
    (url: string, isObjectUrl: boolean, mimeType: string) => {
      setLocalError(null);
      setLoadingImage(true);

      const img = new Image();
      img.onload = () => {
        const natW = img.naturalWidth || 0;
        const natH = img.naturalHeight || 0;
        if (natW < 10 || natH < 10) {
          if (isObjectUrl) URL.revokeObjectURL(url);
          setLoadingImage(false);
          setLocalError('تعذر قراءة أبعاد الصورة، يرجى اختيار صورة أخرى.');
          return;
        }

        imageElementRef.current = img;

        const initialZoom = 1;
        const baseScale = Math.max(CROP_DIAMETER / natW, CROP_DIAMETER / natH);
        const dispH = natH * baseScale * initialZoom;
        const maxY = Math.max(0, (dispH - CROP_DIAMETER) / 2);
        const initialOffsetY = shape === 'circle' && natH > natW * 1.15 ? maxY * 0.35 : 0;

        setCropSource((prev) => {
          if (prev?.isObjectUrl && prev.objectUrl) {
            URL.revokeObjectURL(prev.objectUrl);
          }
          return {
            objectUrl: url,
            isObjectUrl,
            mimeType,
            naturalWidth: natW,
            naturalHeight: natH,
          };
        });
        setZoom(initialZoom);
        setRotation(0);
        setOffset({ x: 0, y: initialOffsetY });
        setLoadingImage(false);
      };

      img.onerror = () => {
        if (isObjectUrl) URL.revokeObjectURL(url);
        setLoadingImage(false);
        setLocalError('تعذر فتح هذه الصورة، يرجى اختيار صورة صالحة.');
      };

      img.src = url;
    },
    [shape]
  );

  const loadFile = useCallback(
    (file: File | undefined | null) => {
      if (!file) return;
      setLocalError(null);

      if (!file.type.startsWith('image/')) {
        setLocalError('يرجى اختيار ملف صورة صالح.');
        return;
      }

      if (file.size > 20 * 1024 * 1024) {
        setLocalError('حجم الصورة الأصلية كبير جداً (الحد الأقصى قبل القص 20 ميجابايت).');
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      loadFromUrl(objectUrl, true, file.type);
    },
    [loadFromUrl]
  );

  useEffect(() => {
    if (!open) {
      clearCropSource();
      return;
    }

    if (initialFile) {
      loadFile(initialFile);
    } else if (initialUrl) {
      const guessedMime = initialUrl.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
      loadFromUrl(initialUrl, false, guessedMime);
    }
  }, [open, initialFile, initialUrl, loadFile, loadFromUrl, clearCropSource]);

  useEffect(() => {
    return () => {
      if (cropSource?.isObjectUrl && cropSource.objectUrl) {
        URL.revokeObjectURL(cropSource.objectUrl);
      }
    };
  }, [cropSource]);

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
    setOffset({ x: 0, y: shape === 'circle' && rotH > rotW * 1.15 ? maxY * 0.35 : 0 });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropSource || busy) return;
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
    if (!cropSource || busy) return;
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

  const handleConfirm = async () => {
    if (!cropSource || !imageElementRef.current || busy) return;
    setLocalError(null);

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

      const outputMime = forcePng || cropSource.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
      if (outputMime === 'image/jpeg') {
        ctx.fillStyle = jpegBackground;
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
            else reject(new Error('تعذر تجهيز الصورة المقصوصة'));
          },
          outputMime,
          0.92,
        );
      });

      const ext = outputMime === 'image/png' ? 'png' : 'jpg';
      await onSaveCropped(blob, ext);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'تعذر قص الصورة وحفظها');
    }
  };

  let previewImgWidth = 0;
  let previewImgHeight = 0;
  if (cropSource) {
    const { rotW, rotH } = getRotatedDimensions(cropSource.naturalWidth, cropSource.naturalHeight, rotation);
    const baseScale = Math.max(CROP_DIAMETER / rotW, CROP_DIAMETER / rotH);
    const scale = baseScale * zoom;
    previewImgWidth = cropSource.naturalWidth * scale;
    previewImgHeight = cropSource.naturalHeight * scale;
  }

  const displayedError = externalError || localError;

  return (
    <div
      className="fixed inset-0 z-[75] bg-black/60 flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="bg-white border border-[#E5E1D8] rounded-2xl max-w-md w-full p-4 sm:p-5 space-y-4 shadow-2xl my-auto max-h-[92dvh] overflow-y-auto overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[#132238]">{title}</h3>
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

        {displayedError && (
          <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-lg text-xs">
            {displayedError}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            loadFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        {cropSource ? (
          <div className="space-y-4">
            <p className="text-xs text-slate-600 flex items-center justify-center gap-1.5 text-center">
              <Move className="w-3.5 h-3.5 text-[#C89B3C] shrink-0" />
              <span>
                {shape === 'circle'
                  ? 'اسحب الصورة وحرّك التكبير لتحديد الجزء المطلوب داخل الدائرة'
                  : 'اسحب الصورة وحرّك التكبير لتحديد الجزء المطلوب داخل الإطار'}
              </span>
            </p>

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
                  alt="معاينة تحديد وقص الصورة"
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

                <div
                  style={{
                    width: CROP_DIAMETER,
                    height: CROP_DIAMETER,
                    boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.72)',
                  }}
                  className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 ${
                    shape === 'circle' ? 'rounded-full' : 'rounded-3xl'
                  } border-2 border-[#E5BD67] pointer-events-none`}
                >
                  <div className="absolute inset-x-4 top-1/2 h-px bg-white/20" />
                  <div className="absolute inset-y-4 left-1/2 w-px bg-white/20" />
                </div>
              </div>
            </div>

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

            {extraControls}

            <div className="space-y-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirm()}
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
                  اختيار صورة أخرى
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onClose}
                  className="py-2 px-3 border border-[#E5E1D8] bg-slate-50 hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="py-6 text-center space-y-4">
            <div className="text-xs text-slate-600">
              {loadingImage ? 'جاري تحميل الصورة...' : 'اختر صورة من جهازك لقصها وتحديد الجزء الظاهر منها.'}
            </div>
            <button
              type="button"
              disabled={busy || loadingImage}
              onClick={() => fileInputRef.current?.click()}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-[#132238] hover:bg-[#1C3150] text-white rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <ImagePlus className="w-4 h-4 text-[#E5BD67]" />
              <span>اختيار صورة من الجهاز</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
