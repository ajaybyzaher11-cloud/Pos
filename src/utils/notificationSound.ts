import { isStandaloneApp } from '../api.ts';

export type NotificationSoundMode = 'device' | 'custom' | 'builtin' | 'muted';

export interface CustomAudioMeta {
  name: string;
  size: number;
  mimeType: string;
  updatedAt: string;
}

interface StoredCustomAudioRecord {
  data: ArrayBuffer;
  mimeType: string;
  name: string;
}

const SOUND_MODE_KEY = 'cb_notif_sound_mode';
const CUSTOM_AUDIO_META_KEY = 'cb_notif_custom_audio_meta';
const CHOICE_PWA_PREFIX = 'cb_notif_choice_pwa_v2_';
const CHOICE_BROWSER_PREFIX = 'cb_notif_choice_browser_v2_';
const PRESENTED_PREFIX = 'cb_presented_notifs_v1_';

const IDB_NAME = 'cb_notifications_audio_db';
const IDB_STORE = 'audio_files';
const IDB_CUSTOM_KEY = 'custom_ringtone';

let sharedAudioCtx: AudioContext | null = null;
let chimeWavUrl: string | null = null;
let fallbackChimeAudio: HTMLAudioElement | null = null;
let fallbackChimePrimed = false;

let activeAudioUserId: number | null = null;
let cachedCustomRecord: StoredCustomAudioRecord | null = null;
let cachedCustomRecordUserId: number | null = null;
let cachedCustomAudioBuffer: AudioBuffer | null = null;
let cachedCustomBlobUrl: string | null = null;
let persistentCustomAudioEl: HTMLAudioElement | null = null;
let customAudioElPrimed = false;

let activeCustomSource: AudioBufferSourceNode | null = null;
let activeCustomGain: GainNode | null = null;
let activeStopTimer: ReturnType<typeof setTimeout> | null = null;
let isCustomCurrentlyPlaying = false;
const playingListeners = new Set<(playing: boolean) => void>();

function resolveTargetUserId(explicitUserId?: number | null): number | null {
  if (typeof explicitUserId === 'number' && Number.isFinite(explicitUserId)) {
    return explicitUserId;
  }
  return activeAudioUserId;
}

function getSoundModeStorageKey(userId?: number | null): string {
  const uid = resolveTargetUserId(userId);
  return uid ? `${SOUND_MODE_KEY}_u_${uid}` : SOUND_MODE_KEY;
}

function getCustomAudioMetaKey(userId?: number | null): string {
  const uid = resolveTargetUserId(userId);
  return uid ? `${CUSTOM_AUDIO_META_KEY}_u_${uid}` : CUSTOM_AUDIO_META_KEY;
}

function getCustomAudioIdbKey(userId?: number | null): string {
  const uid = resolveTargetUserId(userId);
  return uid ? `${IDB_CUSTOM_KEY}_u_${uid}` : IDB_CUSTOM_KEY;
}

export function setNotificationSoundUser(userId: number | null): void {
  if (activeAudioUserId === userId) return;
  activeAudioUserId = userId;
  stopCustomNotificationAudio();
  cachedCustomRecord = null;
  cachedCustomRecordUserId = null;
  cachedCustomAudioBuffer = null;
  if (cachedCustomBlobUrl) {
    URL.revokeObjectURL(cachedCustomBlobUrl);
    cachedCustomBlobUrl = null;
  }
  if (persistentCustomAudioEl) {
    persistentCustomAudioEl.removeAttribute('src');
    persistentCustomAudioEl.load();
  }
  customAudioElPrimed = false;
}

function notifyPlayingListeners(playing: boolean) {
  isCustomCurrentlyPlaying = playing;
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
  cb(isCustomCurrentlyPlaying);
  return () => {
    playingListeners.delete(cb);
  };
}

const SOUND_MIGRATED_KEY = 'cb_notif_sound_v2_migrated';

export function getNotificationSoundMode(userId?: number | null): NotificationSoundMode {
  try {
    const key = getSoundModeStorageKey(userId);
    if (!localStorage.getItem(SOUND_MIGRATED_KEY)) {
      const current = localStorage.getItem(SOUND_MODE_KEY);
      if (current === 'builtin') {
        localStorage.setItem(SOUND_MODE_KEY, 'device');
      }
      localStorage.setItem(SOUND_MIGRATED_KEY, '1');
    }
    const raw = localStorage.getItem(key);
    if (raw === 'device' || raw === 'custom' || raw === 'builtin' || raw === 'muted') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'device';
}

export function setNotificationSoundMode(mode: NotificationSoundMode, userId?: number | null): void {
  try {
    localStorage.setItem(getSoundModeStorageKey(userId), mode);
  } catch {
    // ignore
  }
}

function getChoiceStorageKey(userId: number): string {
  return `${isStandaloneApp() ? CHOICE_PWA_PREFIX : CHOICE_BROWSER_PREFIX}${userId}`;
}

export function getUserNotifChoice(userId: number): 'accepted' | 'declined' | null {
  try {
    const raw = localStorage.getItem(getChoiceStorageKey(userId));
    if (raw === 'accepted' || raw === 'declined') return raw;
  } catch {
    // ignore
  }
  return null;
}

export function setUserNotifChoice(userId: number, choice: 'accepted' | 'declined'): void {
  try {
    localStorage.setItem(getChoiceStorageKey(userId), choice);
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

export function getCustomAudioMeta(userId?: number | null): CustomAudioMeta | null {
  try {
    const raw = localStorage.getItem(getCustomAudioMetaKey(userId));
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

function getOrCreateAudioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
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

function attachCustomBlobUrl(record: StoredCustomAudioRecord): void {
  if (typeof URL === 'undefined' || typeof Audio === 'undefined') return;
  if (cachedCustomBlobUrl) {
    URL.revokeObjectURL(cachedCustomBlobUrl);
    cachedCustomBlobUrl = null;
  }
  const blob = new Blob([record.data], { type: record.mimeType || 'audio/mpeg' });
  const nextUrl = URL.createObjectURL(blob);
  cachedCustomBlobUrl = nextUrl;
  if (!persistentCustomAudioEl) {
    persistentCustomAudioEl = new Audio();
    persistentCustomAudioEl.preload = 'auto';
  }
  persistentCustomAudioEl.src = nextUrl;
  persistentCustomAudioEl.load();
  customAudioElPrimed = false;
}

async function tryDecodeCustomRecord(record: StoredCustomAudioRecord): Promise<AudioBuffer | null> {
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return null;
  try {
    const decoded = await ctx.decodeAudioData(record.data.slice(0));
    cachedCustomAudioBuffer = decoded;
    return decoded;
  } catch {
    return null;
  }
}

async function loadCustomAudioRecord(userId?: number | null): Promise<StoredCustomAudioRecord | null> {
  const uid = resolveTargetUserId(userId);
  if (cachedCustomRecord && cachedCustomRecordUserId === uid) return cachedCustomRecord;
  try {
    const db = await openAudioDb();
    const idbKey = getCustomAudioIdbKey(uid);
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(idbKey);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();

    if (!raw) return null;

    let record: StoredCustomAudioRecord | null = null;
    if (raw instanceof Blob) {
      const data = await raw.arrayBuffer();
      record = {
        data,
        mimeType: raw.type || 'audio/mpeg',
        name: raw instanceof File ? raw.name : 'custom-ringtone',
      };
    } else if (
      typeof raw === 'object' &&
      raw !== null &&
      'data' in raw &&
      (raw as StoredCustomAudioRecord).data instanceof ArrayBuffer
    ) {
      record = raw as StoredCustomAudioRecord;
    }

    if (!record || record.data.byteLength === 0) return null;
    cachedCustomRecord = record;
    cachedCustomRecordUserId = uid;
    attachCustomBlobUrl(record);
    void tryDecodeCustomRecord(record);
    return record;
  } catch {
    return null;
  }
}

export async function preloadCustomNotificationAudio(userId?: number | null): Promise<void> {
  if (getCustomAudioMeta(userId) || getNotificationSoundMode(userId) === 'custom') {
    await loadCustomAudioRecord(userId);
  }
}

export async function saveCustomNotificationAudio(file: File, userId?: number | null): Promise<CustomAudioMeta> {
  const uid = resolveTargetUserId(userId);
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

  // Copy raw bytes immediately so mobile file picker URIs never expire later
  const arrayBuffer = await file.arrayBuffer();
  const record: StoredCustomAudioRecord = {
    data: arrayBuffer,
    mimeType: file.type || 'audio/mpeg',
    name: file.name,
  };

  const db = await openAudioDb();
  const idbKey = getCustomAudioIdbKey(uid);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(record, idbKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('تعذر حفظ النغمة'));
  });
  db.close();

  cachedCustomRecord = record;
  cachedCustomRecordUserId = uid;
  cachedCustomAudioBuffer = null;
  attachCustomBlobUrl(record);
  await tryDecodeCustomRecord(record);

  const meta: CustomAudioMeta = {
    name: file.name,
    size: file.size,
    mimeType: file.type || 'audio/mpeg',
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(getCustomAudioMetaKey(uid), JSON.stringify(meta));
  } catch {
    // ignore
  }
  setNotificationSoundMode('custom', uid);
  return meta;
}

export async function clearCustomNotificationAudio(userId?: number | null): Promise<void> {
  const uid = resolveTargetUserId(userId);
  stopCustomNotificationAudio();
  cachedCustomRecord = null;
  cachedCustomRecordUserId = null;
  cachedCustomAudioBuffer = null;
  if (cachedCustomBlobUrl) {
    URL.revokeObjectURL(cachedCustomBlobUrl);
    cachedCustomBlobUrl = null;
  }
  if (persistentCustomAudioEl) {
    persistentCustomAudioEl.removeAttribute('src');
    persistentCustomAudioEl.load();
  }
  customAudioElPrimed = false;

  try {
    localStorage.removeItem(getCustomAudioMetaKey(uid));
    if (getNotificationSoundMode(uid) === 'custom') {
      setNotificationSoundMode('device', uid);
    }
    const db = await openAudioDb();
    const idbKey = getCustomAudioIdbKey(uid);
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(idbKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    // ignore
  }
}

// Crisp dual-bell smartphone chime (G5 -> D6) with harmonic bell partials
function getOrCreateChimeWavUrl(): string {
  if (chimeWavUrl) return chimeWavUrl;
  const sampleRate = 44100;
  const durationSec = 0.56;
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

  const renderBell = (tRel: number, freq: number, decay: number): number => {
    if (tRel < 0) return 0;
    const attack = Math.min(1, tRel / 0.006);
    const envMain = attack * Math.exp(-tRel * decay);
    const envHarm = attack * Math.exp(-tRel * (decay * 2.1));
    const envShimmer = attack * Math.exp(-tRel * (decay * 3.5));
    return (
      Math.sin(2 * Math.PI * freq * tRel) * envMain * 0.65 +
      Math.sin(2 * Math.PI * (freq * 2) * tRel) * envHarm * 0.24 +
      Math.sin(2 * Math.PI * (freq * 3) * tRel) * envShimmer * 0.1
    );
  };

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const sample = (renderBell(t, 783.99, 11.5) + renderBell(t - 0.095, 1174.66, 7.2)) * 0.52;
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
  try {
    const ctx = getOrCreateAudioCtx();
    if (ctx) {
      if (ctx.state === 'suspended') {
        void ctx
          .resume()
          .then(() => {
            if (cachedCustomRecord && !cachedCustomAudioBuffer) {
              void tryDecodeCustomRecord(cachedCustomRecord);
            }
          })
          .catch(() => {});
      } else if (ctx.state === 'running') {
        if (cachedCustomRecord && !cachedCustomAudioBuffer) {
          void tryDecodeCustomRecord(cachedCustomRecord);
        }
      }
      if (ctx.state === 'running') {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.015);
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

  try {
    if (persistentCustomAudioEl && persistentCustomAudioEl.src && !customAudioElPrimed) {
      persistentCustomAudioEl.muted = true;
      const p = persistentCustomAudioEl.play();
      if (p) {
        void p
          .then(() => {
            if (!persistentCustomAudioEl) return;
            persistentCustomAudioEl.pause();
            persistentCustomAudioEl.currentTime = 0;
            persistentCustomAudioEl.muted = false;
            customAudioElPrimed = true;
          })
          .catch(() => {
            if (persistentCustomAudioEl) persistentCustomAudioEl.muted = false;
          });
      }
    }
  } catch {
    // ignore custom HTMLAudio unlock errors
  }
}

function playFallbackWavChime(): void {
  try {
    const audio = getFallbackChimeAudio();
    if (!audio) return;
    audio.muted = false;
    audio.volume = 0.9;
    audio.currentTime = 0;
    void audio.play().catch(() => {});
  } catch {
    // ignore
  }
}

export function playBuiltInNotifChime(): void {
  try {
    const ctx = getOrCreateAudioCtx();
    if (!ctx) {
      playFallbackWavChime();
      return;
    }

    const scheduleBellNotes = () => {
      try {
        const now = ctx.currentTime;
        const notes = [
          { freq: 783.99, start: 0, dur: 0.28, peak: 0.36 }, // G5
          { freq: 1174.66, start: 0.095, dur: 0.44, peak: 0.4 }, // D6
        ];

        for (const n of notes) {
          const t0 = now + n.start;
          const partials = [
            { mult: 1, gainScale: 1, decayScale: 1 },
            { mult: 2, gainScale: 0.34, decayScale: 0.55 },
            { mult: 3, gainScale: 0.12, decayScale: 0.3 },
          ];
          for (const part of partials) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(n.freq * part.mult, t0);
            gain.gain.setValueAtTime(0.0001, t0);
            gain.gain.linearRampToValueAtTime(n.peak * part.gainScale, t0 + 0.006);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + n.dur * part.decayScale);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(t0);
            osc.stop(t0 + n.dur * part.decayScale + 0.02);
          }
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
            scheduleBellNotes();
          } else {
            playFallbackWavChime();
          }
        })
        .catch(() => {
          playFallbackWavChime();
        });
      return;
    }

    scheduleBellNotes();
  } catch {
    playFallbackWavChime();
  }
}

export function stopCustomNotificationAudio(): void {
  if (activeStopTimer) {
    clearTimeout(activeStopTimer);
    activeStopTimer = null;
  }
  if (activeCustomSource) {
    try {
      activeCustomSource.onended = null;
      activeCustomSource.stop();
      activeCustomSource.disconnect();
    } catch {
      // ignore
    }
    activeCustomSource = null;
  }
  if (activeCustomGain) {
    try {
      activeCustomGain.disconnect();
    } catch {
      // ignore
    }
    activeCustomGain = null;
  }
  if (persistentCustomAudioEl) {
    try {
      persistentCustomAudioEl.pause();
      persistentCustomAudioEl.currentTime = 0;
    } catch {
      // ignore
    }
  }
  notifyPlayingListeners(false);
}

export async function playCustomNotificationAudio(maxDurationMs = 15000): Promise<boolean> {
  const record = await loadCustomAudioRecord();
  if (!record) return false;

  stopCustomNotificationAudio();

  // Primary path: play decoded AudioBuffer through unlocked shared AudioContext (works reliably in background polling on Android Chrome)
  const ctx = getOrCreateAudioCtx();
  if (ctx) {
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const buffer = cachedCustomAudioBuffer ?? (await tryDecodeCustomRecord(record));
      if (buffer && ctx.state === 'running') {
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        gain.gain.setValueAtTime(0.92, ctx.currentTime);
        source.connect(gain);
        gain.connect(ctx.destination);

        activeCustomSource = source;
        activeCustomGain = gain;
        notifyPlayingListeners(true);

        source.onended = () => {
          if (activeCustomSource === source) {
            stopCustomNotificationAudio();
          }
        };

        source.start(0);
        activeStopTimer = setTimeout(() => {
          if (activeCustomSource === source) {
            stopCustomNotificationAudio();
          }
        }, maxDurationMs);
        return true;
      }
    } catch {
      // fall through to persistent HTMLAudioElement
    }
  }

  // Fallback path: pre-primed persistent HTMLAudioElement
  if (!cachedCustomBlobUrl || !persistentCustomAudioEl) {
    attachCustomBlobUrl(record);
  }
  const audio = persistentCustomAudioEl;
  if (!audio) return false;

  const cleanup = () => {
    audio.removeEventListener('ended', cleanup);
    audio.removeEventListener('error', cleanup);
    stopCustomNotificationAudio();
  };

  audio.muted = false;
  audio.volume = 0.92;
  audio.currentTime = 0;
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
