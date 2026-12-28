import { registerSW } from 'virtual:pwa-register';

export interface AppUpdateState {
  currentBuildId: string;
  targetBuildId: string | null;
  updateAvailable: boolean;
  applying: boolean;
  dismissedBanner: boolean;
  justUpdated: boolean;
}

const JUST_UPDATED_STORAGE_KEY = 'cb_just_updated_to';
const DISMISSED_BUILD_STORAGE_KEY = 'cb_dismissed_update_build';
const UPDATE_ATTEMPT_STORAGE_KEY = 'cb_update_attempt_build';
const UPDATE_CACHE_PARAM = '__app_v';
const VERSION_CHECK_INTERVAL_MS = 60 * 1000;
const JUST_UPDATED_TOAST_MS = 5000;

export const CURRENT_APP_BUILD_ID =
  typeof __APP_BUILD_ID__ !== 'undefined' && __APP_BUILD_ID__ ? __APP_BUILD_ID__ : 'dev';

let state: AppUpdateState = {
  currentBuildId: CURRENT_APP_BUILD_ID,
  targetBuildId: null,
  updateAvailable: false,
  applying: false,
  dismissedBanner: false,
  justUpdated: false,
};

const listeners = new Set<(next: AppUpdateState) => void>();
let initialized = false;
let userRequestedUpdate = false;
let reloading = false;
let hadInitialController = false;
let swRegistration: ServiceWorkerRegistration | null = null;
let updateSWFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let checkInFlight = false;
let justUpdatedTimer: number | null = null;

function emit(): void {
  const snapshot = { ...state };
  listeners.forEach((fn) => fn(snapshot));
}

function patchState(patch: Partial<AppUpdateState>): void {
  state = { ...state, ...patch };
  emit();
}

function readStorage(storage: Storage | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(storage: Storage | null, key: string, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function removeStorage(storage: Storage | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function getLocalStorage(): Storage | null {
  return typeof window !== 'undefined' ? window.localStorage : null;
}

function getSessionStorage(): Storage | null {
  return typeof window !== 'undefined' ? window.sessionStorage : null;
}

function stripUpdateCacheParam(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(UPDATE_CACHE_PARAM)) return;
    url.searchParams.delete(UPDATE_CACHE_PARAM);
    const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState({}, '', cleanUrl);
  } catch {
    // ignore URL errors
  }
}

function isRealNewBuild(remoteBuildId: string | null): remoteBuildId is string {
  if (!remoteBuildId) return false;
  const clean = remoteBuildId.trim();
  if (!clean || clean === 'dev') return false;
  if (CURRENT_APP_BUILD_ID === 'dev') return false;
  return clean !== CURRENT_APP_BUILD_ID;
}

export function getAppUpdateState(): AppUpdateState {
  return { ...state };
}

export function subscribeAppUpdate(listener: (next: AppUpdateState) => void): () => void {
  listeners.add(listener);
  listener({ ...state });
  return () => {
    listeners.delete(listener);
  };
}

export function dismissUpdateBanner(): void {
  if (state.targetBuildId) {
    writeStorage(getLocalStorage(), DISMISSED_BUILD_STORAGE_KEY, state.targetBuildId);
  }
  patchState({ dismissedBanner: true });
}

export function restoreUpdateBanner(): void {
  removeStorage(getLocalStorage(), DISMISSED_BUILD_STORAGE_KEY);
  patchState({ dismissedBanner: false });
}

export function clearJustUpdatedBanner(): void {
  if (justUpdatedTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(justUpdatedTimer);
    justUpdatedTimer = null;
  }
  patchState({ justUpdated: false });
}

function clearUpdateAvailable(): void {
  if (!state.updateAvailable && !state.targetBuildId) return;
  patchState({
    updateAvailable: false,
    targetBuildId: null,
    applying: false,
    dismissedBanner: false,
  });
}

function markUpdateAvailable(remoteBuildId: string): void {
  if (!isRealNewBuild(remoteBuildId)) {
    clearUpdateAvailable();
    return;
  }

  // Prevent infinite update banner loops if the user already attempted to apply this exact build in this session
  // and the CDN/browser still served the older HTML transiently.
  const attemptedBuild = readStorage(getSessionStorage(), UPDATE_ATTEMPT_STORAGE_KEY);
  if (attemptedBuild === remoteBuildId) {
    return;
  }

  const dismissedBuild = readStorage(getLocalStorage(), DISMISSED_BUILD_STORAGE_KEY);
  const isAlreadyDismissed = dismissedBuild === remoteBuildId;

  if (
    state.updateAvailable &&
    state.targetBuildId === remoteBuildId &&
    state.dismissedBanner === isAlreadyDismissed
  ) {
    return;
  }

  patchState({
    updateAvailable: true,
    targetBuildId: remoteBuildId,
    dismissedBanner: isAlreadyDismissed,
  });
}

async function resolveActiveRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (swRegistration) return swRegistration;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg =
      (await navigator.serviceWorker.getRegistration('/')) ??
      (await navigator.serviceWorker.getRegistration()) ??
      null;
    if (reg) swRegistration = reg;
    return reg;
  } catch {
    return null;
  }
}

async function fetchRemoteBuildId(): Promise<string | null> {
  const ts = Date.now();
  const candidates = [`/app-version.json?t=${ts}`, `/api/app-version?t=${ts}`];
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-cache, no-store, max-age=0',
          Pragma: 'no-cache',
        },
      });
      if (!res.ok) continue;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) continue;
      const data = (await res.json()) as { buildId?: unknown };
      if (typeof data?.buildId === 'string') {
        const clean = data.buildId.trim();
        if (clean && clean !== 'dev') {
          return clean;
        }
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

async function clearStaleHtmlAndPrecaches(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  try {
    const cacheNames = await window.caches.keys();
    await Promise.allSettled(
      cacheNames
        .filter(
          (name) =>
            name.startsWith('workbox-precache-') ||
            name.startsWith('cb-html-live-')
        )
        .map((name) => window.caches.delete(name))
    );
  } catch {
    // ignore cache API errors
  }
}

export async function checkForAppUpdate(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (CURRENT_APP_BUILD_ID === 'dev') return false;
  if (checkInFlight) return state.updateAvailable;
  checkInFlight = true;
  try {
    const reg = await resolveActiveRegistration();
    const remoteBuildId = await fetchRemoteBuildId();

    if (reg) {
      void reg.update().catch(() => {});
    }

    // Only show an update when the server actually exposes a DIFFERENT buildId.
    if (isRealNewBuild(remoteBuildId)) {
      markUpdateAvailable(remoteBuildId);
      return state.updateAvailable;
    }

    // If we are already on the latest buildId (remoteBuildId === CURRENT_APP_BUILD_ID):
    // clear any stale banner and silently activate any redundant waiting SW of the same build.
    if (remoteBuildId === CURRENT_APP_BUILD_ID) {
      removeStorage(getSessionStorage(), UPDATE_ATTEMPT_STORAGE_KEY);
      removeStorage(getLocalStorage(), DISMISSED_BUILD_STORAGE_KEY);
      clearUpdateAvailable();
      if (reg?.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
    }

    return false;
  } finally {
    checkInFlight = false;
  }
}

function reloadToLatest(targetBuildId: string | null): void {
  if (reloading) return;
  reloading = true;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set(UPDATE_CACHE_PARAM, targetBuildId || String(Date.now()));
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
}

export async function applyAppUpdate(): Promise<void> {
  if (state.applying) return;
  const targetBuildId = state.targetBuildId || `latest-${Date.now()}`;
  userRequestedUpdate = true;
  patchState({ applying: true, dismissedBanner: false });

  // Preserve ALL user data: localStorage, auth session token, cached branding, and Web Push subscription stay intact.
  writeStorage(getSessionStorage(), JUST_UPDATED_STORAGE_KEY, targetBuildId);
  writeStorage(getSessionStorage(), UPDATE_ATTEMPT_STORAGE_KEY, targetBuildId);
  removeStorage(getLocalStorage(), DISMISSED_BUILD_STORAGE_KEY);

  const safetyTimer = window.setTimeout(() => {
    reloadToLatest(targetBuildId);
  }, 4000);

  try {
    await clearStaleHtmlAndPrecaches();

    const reg = await resolveActiveRegistration();
    if (reg) {
      await reg.update().catch(() => {});

      const waitingWorker = reg.waiting;
      if (waitingWorker) {
        waitingWorker.postMessage({ type: 'SKIP_WAITING' });
      } else if (reg.installing) {
        await new Promise<void>((resolve) => {
          const worker = reg.installing!;
          const timer = window.setTimeout(resolve, 2500);
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && reg.waiting) {
              reg.waiting.postMessage({ type: 'SKIP_WAITING' });
              window.clearTimeout(timer);
              resolve();
            } else if (worker.state === 'activated' || worker.state === 'redundant') {
              window.clearTimeout(timer);
              resolve();
            }
          });
        });
      }
    }

    if (updateSWFn && swRegistration?.waiting) {
      await updateSWFn(false).catch(() => {});
    }

    window.clearTimeout(safetyTimer);
    reloadToLatest(targetBuildId);
  } catch {
    window.clearTimeout(safetyTimer);
    reloadToLatest(targetBuildId);
  }
}

export function initAppUpdater(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  stripUpdateCacheParam();

  const justUpdatedFlag = readStorage(getSessionStorage(), JUST_UPDATED_STORAGE_KEY);
  if (justUpdatedFlag) {
    removeStorage(getSessionStorage(), JUST_UPDATED_STORAGE_KEY);
    // Only show "تم تثبيت التحديث بنجاح" when we actually moved off the previous build or cleared cleanly.
    state = { ...state, justUpdated: true };
    if (justUpdatedFlag === CURRENT_APP_BUILD_ID) {
      removeStorage(getSessionStorage(), UPDATE_ATTEMPT_STORAGE_KEY);
      removeStorage(getLocalStorage(), DISMISSED_BUILD_STORAGE_KEY);
    }
    justUpdatedTimer = window.setTimeout(() => {
      clearJustUpdatedBanner();
    }, JUST_UPDATED_TOAST_MS);
  }

  if ('serviceWorker' in navigator) {
    hadInitialController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadInitialController) {
        hadInitialController = true;
        return;
      }
      if (navigator.onLine === false) return;
      if (userRequestedUpdate) {
        reloadToLatest(state.targetBuildId);
      }
    });
  }

  if (navigator.onLine !== false) {
    void checkForAppUpdate();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      void checkForAppUpdate();
    }
  });

  window.addEventListener('focus', () => {
    if (navigator.onLine !== false) {
      void checkForAppUpdate();
    }
  });

  window.addEventListener('online', () => {
    void checkForAppUpdate();
  });

  window.setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      void checkForAppUpdate();
    }
  }, VERSION_CHECK_INTERVAL_MS);

  updateSWFn = registerSW({
    immediate: true,
    onNeedReload() {
      if (CURRENT_APP_BUILD_ID === 'dev') return;
      void checkForAppUpdate();
    },
    onNeedRefresh() {
      if (CURRENT_APP_BUILD_ID === 'dev') return;
      void checkForAppUpdate();
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      swRegistration = registration;
      if (navigator.onLine !== false) {
        void checkForAppUpdate();
      }
    },
  });
}
