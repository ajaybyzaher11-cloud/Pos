import React, { useEffect, useId, useRef, useState } from 'react';
import type { Html5Qrcode } from 'html5-qrcode';
import { Camera, CheckCircle2, AlertCircle, X } from 'lucide-react';

interface BarcodeScannerModalProps {
  open: boolean;
  title?: string;
  description?: string;
  lastMatchText?: string | null;
  lastErrorText?: string | null;
  extraContent?: React.ReactNode;
  singleShot?: boolean;
  onScanCode: (code: string) => boolean | void;
  onClose: () => void;
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  open,
  title = 'ماسح الباركود ورمز QR بالكاميرا',
  description = 'وجّه الكاميرا نحو الباركود أو رمز QR الموجود على المنتج.',
  lastMatchText,
  lastErrorText,
  extraContent,
  singleShot = false,
  onScanCode,
  onClose,
}) => {
  const reactId = useId();
  const readerId = `cb-barcode-reader-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const runningRef = useRef(false);
  const onScanRef = useRef(onScanCode);
  const singleShotRef = useRef(singleShot);
  const didScanRef = useRef(false);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    onScanRef.current = onScanCode;
  }, [onScanCode]);

  useEffect(() => {
    singleShotRef.current = singleShot;
  }, [singleShot]);

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    runningRef.current = false;
    didScanRef.current = false;
    lastScanRef.current = { code: '', at: 0 };
    setCameraError(null);
    setStarting(true);

    const safeDispose = async (inst: Html5Qrcode | null, checkRunning = true) => {
      if (!inst) return;
      try {
        if (!checkRunning || inst.isScanning) {
          await inst.stop();
        }
      } catch {
        // ignore if scanner is already stopped or failed to start
      }
      try {
        inst.clear();
      } catch {
        // ignore clear errors
      }
    };

    const startScanner = async () => {
      await new Promise((r) => setTimeout(r, 80));
      if (cancelled) return;

      const el = document.getElementById(readerId);
      if (!el) return;

      const { Html5Qrcode: Html5QrcodeClass } = await import('html5-qrcode');
      if (cancelled) return;

      const instance = new Html5QrcodeClass(readerId, {
        verbose: false,
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
      });
      scannerRef.current = instance;

      const handleDecoded = (decodedText: string) => {
        if (didScanRef.current) return;
        const clean = decodedText.trim();
        if (!clean) return;
        const now = Date.now();
        if (lastScanRef.current.code === clean && now - lastScanRef.current.at < 1400) {
          return;
        }
        lastScanRef.current = { code: clean, at: now };
        const result = onScanRef.current(clean);
        if (singleShotRef.current && result !== false) {
          didScanRef.current = true;
        }
      };

      const config = {
        fps: 12,
        qrbox: (viewfinderWidth: number, viewfinderHeight: number) => {
          const side = Math.max(165, Math.min(260, Math.floor(Math.min(viewfinderWidth, viewfinderHeight) * 0.74)));
          return { width: side, height: side };
        },
        aspectRatio: 1.333,
      };

      try {
        await instance.start({ facingMode: 'environment' }, config, handleDecoded, () => {});
        if (cancelled) {
          await safeDispose(instance, false);
          return;
        }
        runningRef.current = true;
        setStarting(false);
      } catch {
        try {
          const cameras = await Html5QrcodeClass.getCameras();
          if (cancelled) {
            await safeDispose(instance, true);
            return;
          }
          if (cameras && cameras.length > 0) {
            await instance.start(cameras[0].id, config, handleDecoded, () => {});
            if (cancelled) {
              await safeDispose(instance, false);
              return;
            }
            runningRef.current = true;
            setStarting(false);
          } else {
            setCameraError('لم يتم العثور على كاميرا متاحة على هذا الجهاز.');
            setStarting(false);
          }
        } catch {
          if (!cancelled) {
            setCameraError('تعذر تشغيل الكاميرا. تأكد من منح إذن الكاميرا للمتصفح أو استخدم جهاز السكانر.');
            setStarting(false);
          }
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      const inst = scannerRef.current;
      const wasRunning = runningRef.current;
      scannerRef.current = null;
      runningRef.current = false;
      void safeDispose(inst, !wasRunning);
    };
  }, [open, readerId]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black/60 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] overflow-hidden max-h-[92dvh] flex flex-col my-auto">
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-[#E5E1D8] shrink-0">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-[#C89B3C]" />
            <h3 className="text-base font-bold text-[#132238]">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-3">
          <div className="text-xs text-slate-600">{description}</div>

          <div className="relative bg-[#132238] rounded-xl overflow-hidden min-h-[240px] flex items-center justify-center">
            <div id={readerId} className="w-full" />
            {starting && !cameraError && (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-white bg-[#132238]/80">
                جاري فتح الكاميرا...
              </div>
            )}
          </div>

          {cameraError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{cameraError}</span>
            </div>
          )}

          {lastMatchText && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{lastMatchText}</span>
            </div>
          )}

          {lastErrorText && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
              <span>{lastErrorText}</span>
            </div>
          )}

          {extraContent}

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 bg-[#132238] text-white text-xs font-bold rounded-lg cursor-pointer"
            >
              إغلاق الكاميرا
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
