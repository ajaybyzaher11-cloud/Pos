import React, { useRef, useState } from 'react';
import { BellOff, BellRing, Music, Play, Smartphone, Square, Trash2, Upload, Volume2 } from 'lucide-react';
import {
  playBuiltInNotifChime,
  playCustomNotificationAudio,
  stopCustomNotificationAudio,
  unlockNotificationAudio,
  type CustomAudioMeta,
  type NotificationSoundMode,
} from '../utils/notificationSound.ts';

interface NotificationConsentModalProps {
  open: boolean;
  enabling: boolean;
  onAccept: () => Promise<void>;
  onDecline: () => void;
}

export const NotificationConsentModal: React.FC<NotificationConsentModalProps> = ({
  open,
  enabling,
  onAccept,
  onDecline,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[90] bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        className="w-[min(22rem,calc(100vw-2rem))] max-h-[90dvh] overflow-y-auto overscroll-contain my-auto bg-white rounded-2xl border border-[#E5E1D8] shadow-2xl p-5 text-center space-y-4"
      >
        <div className="w-11 h-11 mx-auto rounded-xl bg-[#132238] flex items-center justify-center shadow-sm">
          <BellRing className="w-5 h-5 text-[#E5BD67]" />
        </div>

        <div className="space-y-1.5">
          <h3 className="text-sm font-bold text-[#132238]">تفعيل إشعارات الشاشة وصوت الجهاز</h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            تصلك إشعارات المبيعات والمرتجعات والهالك والملاحظات والدردشة مباشرة على شاشة الهاتف وبصوت إشعارات جهازك الأصلي.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            disabled={enabling}
            onClick={() => {
              unlockNotificationAudio();
              void onAccept();
            }}
            className="py-2.5 px-3 rounded-xl bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold disabled:opacity-60 cursor-pointer"
          >
            {enabling ? 'جاري التفعيل...' : 'موافق'}
          </button>
          <button
            type="button"
            disabled={enabling}
            onClick={onDecline}
            className="py-2.5 px-3 rounded-xl border border-[#D8D3C8] hover:bg-[#FAF8F3] text-xs font-semibold text-slate-700 cursor-pointer"
          >
            لا شكراً
          </button>
        </div>
      </div>
    </div>
  );
};

interface NotificationSoundControlsProps {
  soundMode: NotificationSoundMode;
  customAudioMeta: CustomAudioMeta | null;
  isCustomPlaying: boolean;
  onChangeSoundMode: (mode: NotificationSoundMode) => void;
  onUploadCustomAudio: (file: File) => Promise<void>;
  onClearCustomAudio: () => Promise<void>;
}

export const NotificationSoundControls: React.FC<NotificationSoundControlsProps> = ({
  soundMode,
  customAudioMeta,
  isCustomPlaying,
  onChangeSoundMode,
  onUploadCustomAudio,
  onClearCustomAudio,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      await onUploadCustomAudio(file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'تعذر حفظ النغمة');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="pt-2 mt-1.5 border-t border-[#E5E1D8] space-y-2">
      <div className="flex items-center justify-between text-[11px] font-bold text-[#132238]">
        <span>صوت الإشعارات</span>
        {isCustomPlaying && (
          <button
            type="button"
            onClick={() => stopCustomNotificationAudio()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-600 text-white text-[10px] font-bold cursor-pointer"
          >
            <Square className="w-2.5 h-2.5" />
            إيقاف الصوت
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
        <button
          type="button"
          onClick={() => {
            unlockNotificationAudio();
            onChangeSoundMode('device');
          }}
          className={`px-2 py-1.5 rounded-lg border font-semibold flex items-center justify-center gap-1 cursor-pointer ${
            soundMode === 'device'
              ? 'bg-[#132238] text-white border-[#132238]'
              : 'bg-white text-[#132238] border-[#D8D3C8]'
          }`}
          title="يصدر صوت إشعارات الهاتف أو الكمبيوتر الافتراضي"
        >
          <Smartphone className="w-3 h-3 shrink-0" />
          <span>صوت الجهاز</span>
        </button>

        <button
          type="button"
          onClick={() => {
            unlockNotificationAudio();
            if (customAudioMeta) {
              onChangeSoundMode('custom');
            } else {
              fileInputRef.current?.click();
            }
          }}
          className={`px-2 py-1.5 rounded-lg border font-semibold flex items-center justify-center gap-1 cursor-pointer ${
            soundMode === 'custom'
              ? 'bg-[#132238] text-white border-[#132238]'
              : 'bg-white text-[#132238] border-[#D8D3C8]'
          }`}
          title="اختيار أغنية أو نغمة مخصصة من جهازك"
        >
          <Music className="w-3 h-3 shrink-0" />
          <span>نغمة مخصصة</span>
        </button>

        <button
          type="button"
          onClick={() => {
            unlockNotificationAudio();
            onChangeSoundMode('builtin');
            playBuiltInNotifChime();
          }}
          className={`px-2 py-1.5 rounded-lg border font-semibold flex items-center justify-center gap-1 cursor-pointer ${
            soundMode === 'builtin'
              ? 'bg-[#132238] text-white border-[#132238]'
              : 'bg-white text-[#132238] border-[#D8D3C8]'
          }`}
        >
          <Volume2 className="w-3 h-3 shrink-0" />
          <span>نغمة قياسية</span>
        </button>

        <button
          type="button"
          onClick={() => {
            stopCustomNotificationAudio();
            onChangeSoundMode('muted');
          }}
          className={`px-2 py-1.5 rounded-lg border font-semibold flex items-center justify-center gap-1 cursor-pointer ${
            soundMode === 'muted'
              ? 'bg-[#132238] text-white border-[#132238]'
              : 'bg-white text-[#132238] border-[#D8D3C8]'
          }`}
        >
          <BellOff className="w-3 h-3 shrink-0" />
          <span>صامت</span>
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {(soundMode === 'custom' || customAudioMeta) && (
        <div className="p-2 rounded-lg bg-white border border-[#E5E1D8] space-y-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-semibold text-[#132238]">
              {customAudioMeta ? `🎵 ${customAudioMeta.name}` : 'لم يتم اختيار ملف صوتي بعد'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] text-[#132238] font-semibold cursor-pointer"
            >
              <Upload className="w-3 h-3" />
              {uploading ? 'جاري التحميل...' : customAudioMeta ? 'تغيير الأغنية / النغمة' : 'اختيار من الجهاز'}
            </button>
            {customAudioMeta && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    unlockNotificationAudio();
                    if (isCustomPlaying) {
                      stopCustomNotificationAudio();
                    } else {
                      void playCustomNotificationAudio();
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold cursor-pointer"
                >
                  {isCustomPlaying ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {isCustomPlaying ? 'إيقاف' : 'تشغيل'}
                </button>
                <button
                  type="button"
                  onClick={() => void onClearCustomAudio()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-50 border border-red-200 text-red-700 font-semibold cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  حذف
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {uploadError && <div className="text-[11px] text-red-600">{uploadError}</div>}
    </div>
  );
};
