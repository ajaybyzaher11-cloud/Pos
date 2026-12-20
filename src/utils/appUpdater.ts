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
const VERSION_CHECK_INTERVAL_MS = 2 * 60 * 1000;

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

function emit(): void {
  const snapshot = { ...state };
  listeners.forEach((fn) => fn(snapshot));
}

function patchState(patch: Partial<AppUpdateState>): void {
  state = { ...state, ...patch };
  emit();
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
  patchState({ dismissedBanner: true });
}

export function restoreUpdateBanner(): void {
  patchState({ dismissedBanner: false });
}

export function clearJustUpdatedBanner(): void {
  patchState({ justUpdated: false });
}

function markUpdateAvailable(targetBuildId?: string | null): void {
  const resolvedTarget =
    (typeof targetBuildId === 'string' && targetBuildId.trim()) ||
    state.targetBuildId ||
    `sw-${CURRENT_APP_BUILD_ID}`;

  const isNewTarget = state.targetBuildId !== resolvedTarget;
  patchState({
    updateAvailable: true,
    targetBuildId: resolvedTarget,
    dismissedBanner: isNewTarget ? false : state.dismissedBanner,
  });
}

async function fetchRemoteBuildId(): Promise<string | null> {
  const ts = Date.now();
  const candidates = [`/app-version.json?t=${ts}`, `/api/app-version?t=${ts}`];
  for (const url of candidates) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) continue;
      const data = (await res.json()) as { buildId?: unknown };
      if (typeof data?.buildId === 'string' && data.buildId.trim()) {
        return data.buildId.trim();
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function checkForAppUpdate(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (checkInFlight) return state.updateAvailable;
  checkInFlight = true;
  try {
    if (swRegistration) {
      await swRegistration.update().catch(() => {});
      if (swRegistration.waiting) {
        const remoteId = await fetchRemoteBuildId();
        if (remoteId && remoteId !== 'dev' && remoteId !== CURRENT_APP_BUILD_ID) {
          markUpdateAvailable(remoteId);
          return true;
        }
        if (CURRENT_APP_BUILD_ID !== 'dev') {
          markUpdateAvailable(`sw-${Date.now()}`);
          return true;
        }
      }
    }

    if (CURRENT_APP_BUILD_ID === 'dev') {
      return false;
    }

    const remoteBuildId = await fetchRemoteBuildId();
    if (remoteBuildId && remoteBuildId !== 'dev' && remoteBuildId !== CURRENT_APP_BUILD_ID) {
      markUpdateAvailable(remoteBuildId);
      if (swRegistration) {
        void swRegistration.update().catch(() => {});
      }
      return true;
    }
  } finally {
    checkInFlight = false;
  }
  return state.updateAvailable;
}

function reloadOnce(): void {
  if (reloading) return;
  reloading = true;
  window.location.reload();
}

export async function applyAppUpdate(): Promise<void> {
  if (state.applying) return;
  userRequestedUpdate = true;
  patchState({ applying: true, dismissedBanner: false });

  // Preserve ALL user data: localStorage, auth session token, cached branding, and server DB are untouched.
  try {
    sessionStorage.setItem(JUST_UPDATED_STORAGE_KEY, state.targetBuildId || 'latest');
  } catch {
    // ignore storage errors
  }

  const safetyTimer = window.setTimeout(() => {
    reloadOnce();
  }, 5500);

  try {
    if (swRegistration) {
      await swRegistration.update().catch(() => {});

      const waitingWorker = swRegistration.waiting;
      if (waitingWorker) {
        waitingWorker.postMessage({ type: 'SKIP_WAITING' });
      } else if (swRegistration.installing) {
        await new Promise<void>((resolve) => {
          const worker = swRegistration!.installing!;
          const timer = window.setTimeout(resolve, 3500);
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && swRegistration?.waiting) {
              swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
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

    // If no controllerchange reload fired within a short moment (e.g., update came from CDN before SW waiting),
    // reload directly so the browser fetches the fresh index.html and hashed bundles while keeping all saved data.
    if (!reloading) {
      if (!swRegistration?.waiting) {
        window.clearTimeout(safetyTimer);
        reloadOnce();
      }
    }
  } catch {
    window.clearTimeout(safetyTimer);
    reloadOnce();
  }
}

export function initAppUpdater(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  try {
    const justUpdatedFlag = sessionStorage.getItem(JUST_UPDATED_STORAGE_KEY);
    if (justUpdatedFlag) {
      sessionStorage.removeItem(JUST_UPDATED_STORAGE_KEY);
      state = { ...state, justUpdated: true };
    }
  } catch {
    // ignore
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
        reloadOnce();
      }
    });
  }

  updateSWFn = registerSW({
    immediate: true,
    onNeedRefresh() {
      if (CURRENT_APP_BUILD_ID === 'dev') return;
      void fetchRemoteBuildId().then((remoteId) => {
        markUpdateAvailable(remoteId || `sw-${Date.now()}`);
      });
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      swRegistration = registration;

      if (registration.waiting && CURRENT_APP_BUILD_ID !== 'dev') {
        void fetchRemoteBuildId().then((remoteId) => {
          markUpdateAvailable(remoteId || `sw-${Date.now()}`);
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

      window.addEventListener('online', () => {
        void checkForAppUpdate();
      });

      window.setInterval(() => {
        if (document.visibilityState === 'visible' && navigator.onLine !== false) {
          void checkForAppUpdate();
        }
      }, VERSION_CHECK_INTERVAL_MS);
    },
  });
}
