export type NotificationSoundMode = 'device' | 'custom' | 'builtin' | 'muted';

export interface CustomAudioMeta {
  name: string;
  size: number;
  mimeType: string;
  updatedAt: string;
}

const SOUND_MODE_KEY = 'cb_notif_sound_mode';
const CUSTOM_AUDIO_META_KEY = 'cb_notif_custom_audio_meta';
const CHOICE_PREFIX = 'cb_notif_popup_v3_';
const PRESENTED_PREFIX = 'cb_presented_notifs_v1_';

const IDB_NAME = 'cb_notifications_audio_db';
const IDB_STORE = 'audio_files';
const IDB_CUSTOM_KEY = 'custom_ringtone';

let sharedAudioCtx: AudioContext | null = null;
let chimeWavUrl: string | null = null;
let fallbackChimeAudio: HTMLAudioElement | null = null;
let fallbackChimePrimed = false;
let activeCustomAudio: HTMLAudioElement | null = null;
let activeCustomUrl: string | null = null;
let activeStopTimer: ReturnType<typeof setTimeout> | null = null;
const playingListeners = new Set<(playing: boolean) => void>();

function notifyPlayingListeners(playing: boolean) {
  for (const cb of playingListeners) {
    try {
      cb(playing);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeCustomAudioPlaying(cb: (playing: boolean) => void): () => void {
  playingListeners.add(cb);
  cb(Boolean(activeCustomAudio));
  return () => {
    playingListeners.delete(cb);
  };
}

export function getNotificationSoundMode(): NotificationSoundMode {
  try {
    const raw = localStorage.getItem(SOUND_MODE_KEY);
    if (raw === 'device' || raw === 'custom' || raw === 'builtin' || raw === 'muted') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'device';
}

export function setNotificationSoundMode(mode: NotificationSoundMode): void {
  try {
    localStorage.setItem(SOUND_MODE_KEY, mode);
  } catch {
    // ignore
  }
}

export function getUserNotifChoice(userId: number): 'accepted' | 'declined' | null {
  try {
    const raw = localStorage.getItem(`${CHOICE_PREFIX}${userId}`);
    if (raw === 'accepted' || raw === 'declined') return raw;
  } catch {
    // ignore
  }
  return null;
}

export function setUserNotifChoice(userId: number, choice: 'accepted' | 'declined'): void {
  try {
    localStorage.setItem(`${CHOICE_PREFIX}${userId}`, choice);
  } catch {
    // ignore
  }
}

export function loadPresentedNotifState(userId: number): { hasHistory: boolean; ids: Set<string> } {
  try {
    const raw = localStorage.getItem(`${PRESENTED_PREFIX}${userId}`);
    if (raw === null) {
      return { hasHistory: false, ids: new Set() };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return {
        hasHistory: true,
        ids: new Set(parsed.filter((x): x is string => typeof x === 'string')),
      };
    }
  } catch {
    // ignore
  }
  return { hasHistory: false, ids: new Set() };
}

export function savePresentedNotifIds(userId: number, ids: Set<string>): void {
  try {
    const trimmed = Array.from(ids).slice(-140);
    localStorage.setItem(`${PRESENTED_PREFIX}${userId}`, JSON.stringify(trimmed));
  } catch {
    // ignore
  }
}

export function getCustomAudioMeta(): CustomAudioMeta | null {
  try {
    const raw = localStorage.getItem(CUSTOM_AUDIO_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CustomAudioMeta>;
    if (typeof parsed.name === 'string' && typeof parsed.size === 'number') {
      return {
        name: parsed.name,
        size: parsed.size,
        mimeType: typeof parsed.mimeType === 'string' ? parsed.mimeType : 'audio/mpeg',
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function openAudioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('المتصفح لا يدعم حفظ الملفات الصوتية محلياً'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('تعذر فتح قاعدة الصوت المحلية'));
  });
}

export async function saveCustomNotificationAudio(file: File): Promise<CustomAudioMeta> {
  const maxBytes = 20 * 1024 * 1024;
  if (file.size <= 0) {
    throw new Error('الملف الصوتي فارغ');
  }
  if (file.size > maxBytes) {
    throw new Error('حجم الملف الصوتي يتجاوز الحد المسموح (20 ميجابايت)');
  }
  const lower = file.name.toLowerCase();
  const isAudioMime = file.type.startsWith('audio/') || file.type === 'video/mp4' || file.type === 'application/ogg';
  const isAudioExt = /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm|amr)$/i.test(lower);
  if (!isAudioMime && !isAudioExt) {
    throw new Error('يرجى اختيار ملف صوتي صالح (MP3, WAV, M4A, OGG...)');
  }

  const db = await openAudioDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(file, IDB_CUSTOM_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('تعذر حفظ النغمة'));
  });
  db.close();

  const meta: CustomAudioMeta = {
    name: file.name,
    size: file.size,
    mimeType: file.type || 'audio/mpeg',
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(CUSTOM_AUDIO_META_KEY, JSON.stringify(meta));
  } catch {
    // ignore
  }
  setNotificationSoundMode('custom');
  return meta;
}

async function loadCustomAudioBlob(): Promise<Blob | null> {
  try {
    const db = await openAudioDb();
    const blob = await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_CUSTOM_KEY);
      req.onsuccess = () => resolve((req.result as Blob | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return blob;
  } catch {
    return null;
  }
}

export async function clearCustomNotificationAudio(): Promise<void> {
  stopCustomNotificationAudio();
  try {
    localStorage.removeItem(CUSTOM_AUDIO_META_KEY);
    if (getNotificationSoundMode() === 'custom') {
      setNotificationSoundMode('device');
    }
    const db = await openAudioDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_CUSTOM_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore
  }
}

function getOrCreateChimeWavUrl(): string {
  if (chimeWavUrl) return chimeWavUrl;
  const sampleRate = 22050;
  const durationSec = 0.38;
  const numSamples = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    let env = 0;
    let freq = 880;
    if (t < 0.12) {
      freq = 880;
      env = Math.sin((Math.PI * t) / 0.12);
    } else if (t < 0.24) {
      freq = 1174.66;
      env = Math.sin((Math.PI * (t - 0.12)) / 0.12);
    } else {
      freq = 1318.51;
      env = Math.max(0, 1 - (t - 0.24) / 0.14);
    }
    const sample = Math.sin(2 * Math.PI * freq * t) * env * 0.55;
    view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(sample * 32767))), true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  chimeWavUrl = URL.createObjectURL(blob);
  return chimeWavUrl;
}

function getFallbackChimeAudio(): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  if (!fallbackChimeAudio) {
    fallbackChimeAudio = new Audio(getOrCreateChimeWavUrl());
    fallbackChimeAudio.preload = 'auto';
  }
  return fallbackChimeAudio;
}

export function unlockNotificationAudio(): void {
  if (sharedAudioCtx && sharedAudioCtx.state === 'running' && fallbackChimePrimed) {
    return;
  }
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
        sharedAudioCtx = new AudioCtx();
      }
      if (sharedAudioCtx.state === 'suspended') {
        void sharedAudioCtx.resume().catch(() => {});
      }
      if (sharedAudioCtx.state === 'running') {
        const osc = sharedAudioCtx.createOscillator();
        const gain = sharedAudioCtx.createGain();
        gain.gain.setValueAtTime(0.0001, sharedAudioCtx.currentTime);
        osc.connect(gain);
        gain.connect(sharedAudioCtx.destination);
        osc.start();
        osc.stop(sharedAudioCtx.currentTime + 0.02);
      }
    }
  } catch {
    // ignore WebAudio unlock errors
  }

  try {
    const audio = getFallbackChimeAudio();
    if (audio && !fallbackChimePrimed) {
      audio.muted = true;
      const p = audio.play();
      if (p) {
        void p
          .then(() => {
            audio.pause();
            audio.currentTime = 0;
            audio.muted = false;
            fallbackChimePrimed = true;
          })
          .catch(() => {
            audio.muted = false;
          });
      }
    }
  } catch {
    // ignore HTMLAudio unlock errors
  }
}

function playFallbackWavChime(): void {
  try {
    const audio = getFallbackChimeAudio();
    if (!audio) return;
    audio.muted = false;
    audio.volume = 0.85;
    audio.currentTime = 0;
    void audio.play().catch(() => {});
  } catch {
    // ignore
  }
}

export function playBuiltInNotifChime(): void {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      playFallbackWavChime();
      return;
    }
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    const ctx = sharedAudioCtx;

    const scheduleNotes = () => {
      try {
        const now = ctx.currentTime;
        const notes = [
          { freq: 880, start: 0, dur: 0.13 },
          { freq: 1174.66, start: 0.11, dur: 0.14 },
          { freq: 1318.51, start: 0.22, dur: 0.2 },
        ];
        for (const n of notes) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(n.freq, now + n.start);
          gain.gain.setValueAtTime(0.001, now + n.start);
          gain.gain.linearRampToValueAtTime(0.36, now + n.start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + n.start);
          osc.stop(now + n.start + n.dur + 0.02);
        }
      } catch {
        playFallbackWavChime();
      }
    };

    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') {
            scheduleNotes();
          } else {
            playFallbackWavChime();
          }
        })
        .catch(() => {
          playFallbackWavChime();
        });
      return;
    }

    scheduleNotes();
  } catch {
    playFallbackWavChime();
  }
}

export function stopCustomNotificationAudio(): void {
  if (activeStopTimer) {
    clearTimeout(activeStopTimer);
    activeStopTimer = null;
  }
  if (activeCustomAudio) {
    try {
      activeCustomAudio.pause();
      activeCustomAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activeCustomAudio = null;
  }
  if (activeCustomUrl) {
    URL.revokeObjectURL(activeCustomUrl);
    activeCustomUrl = null;
  }
  notifyPlayingListeners(false);
}

export async function playCustomNotificationAudio(maxDurationMs = 15000): Promise<boolean> {
  const blob = await loadCustomAudioBlob();
  if (!blob) return false;

  stopCustomNotificationAudio();

  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  audio.volume = 0.9;
  activeCustomAudio = audio;
  activeCustomUrl = url;

  const cleanup = () => {
    if (activeCustomAudio === audio) {
      stopCustomNotificationAudio();
    }
  };

  audio.addEventListener('ended', cleanup);
  audio.addEventListener('error', cleanup);

  try {
    await audio.play();
    notifyPlayingListeners(true);
    activeStopTimer = setTimeout(cleanup, maxDurationMs);
    return true;
  } catch {
    cleanup();
    return false;
  }
}
