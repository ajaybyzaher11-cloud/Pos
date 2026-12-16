const PWA_AUTH_TOKEN_STORAGE_KEY = 'cb_auth_token_pwa_v2';
const BROWSER_AUTH_TOKEN_STORAGE_KEY = 'cb_auth_token_session';
const LEGACY_SHARED_TOKEN_KEYS = ['cb_auth_token', 'cb_auth_token_pwa'];

export function isStandaloneApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
    if ((window.navigator as { standalone?: boolean }).standalone === true) return true;
    if (new URLSearchParams(window.location.search).get('source') === 'pwa') return true;
  } catch {
    // ignore
  }
  return false;
}

function removeLegacyTokenKeys(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    for (const legacyKey of LEGACY_SHARED_TOKEN_KEYS) {
      localStorage.removeItem(legacyKey);
    }
  } catch {
    // ignore
  }
}

export function clearPwaStoredSession(): void {
  try {
    removeLegacyTokenKeys();
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(PWA_AUTH_TOKEN_STORAGE_KEY);
      const keysToDelete: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith('cb_notif_choice_pwa_') ||
            key.startsWith('cb_notif_choice_u_') ||
            key.startsWith('cb_notif_popup_v3_'))
        ) {
          keysToDelete.push(key);
        }
      }
      for (const k of keysToDelete) {
        localStorage.removeItem(k);
      }
    }
    if (isStandaloneApp()) {
      memoryToken = null;
    }
  } catch {
    // ignore
  }
}

function readStoredToken(): string | null {
  try {
    removeLegacyTokenKeys();
    if (isStandaloneApp()) {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(PWA_AUTH_TOKEN_STORAGE_KEY);
      return raw && raw.trim() ? raw.trim() : null;
    }
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(BROWSER_AUTH_TOKEN_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

let memoryToken: string | null = readStoredToken();
let unauthorizedHandler: ((message: string) => void) | null = null;

export function setAuthToken(token: string | null) {
  memoryToken = token;
  try {
    removeLegacyTokenKeys();
    if (isStandaloneApp()) {
      if (typeof localStorage !== 'undefined') {
        if (token) {
          localStorage.setItem(PWA_AUTH_TOKEN_STORAGE_KEY, token);
        } else {
          localStorage.removeItem(PWA_AUTH_TOKEN_STORAGE_KEY);
        }
      }
    } else if (typeof sessionStorage !== 'undefined') {
      if (token) {
        sessionStorage.setItem(BROWSER_AUTH_TOKEN_STORAGE_KEY, token);
      } else {
        sessionStorage.removeItem(BROWSER_AUTH_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function getAuthToken(): string | null {
  if (!memoryToken) {
    memoryToken = readStoredToken();
  }
  return memoryToken;
}

export function setUnauthorizedHandler(handler: ((message: string) => void) | null) {
  unauthorizedHandler = handler;
}

export interface ApiFetchOptions extends RequestInit {
  skipUnauthorizedHandler?: boolean;
}

export async function apiFetch<T>(url: string, options: ApiFetchOptions = {}): Promise<T> {
  const { skipUnauthorizedHandler, ...fetchInit } = options;
  const headers = new Headers(fetchInit.headers);
  if (!headers.has('Content-Type') && fetchInit.body && !(fetchInit.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const activeToken = getAuthToken();
  const hadToken = Boolean(activeToken);
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }

  let res: Response;
  try {
    res = await fetch(url, { ...fetchInit, headers });
  } catch {
    throw new Error('تعذر الاتصال بالخادم، يرجى التحقق من اتصال الإنترنت');
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }
  if (!res.ok) {
    const errMsg = typeof data.error === 'string' ? data.error : `خطأ في الطلب (${res.status})`;
    if (res.status === 401 && hadToken && !skipUnauthorizedHandler) {
      setAuthToken(null);
      unauthorizedHandler?.(errMsg);
    }
    throw new Error(errMsg);
  }
  return data as T;
}

export function formatMoney(amount: number, symbol: string): string {
  const formatted = Number(amount).toLocaleString('en-US', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  if (symbol === '$' || symbol === '€') {
    return `${symbol}${formatted}`;
  }
  return `${formatted} ${symbol}`;
}

export function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('ar-EG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function formatTimeOnly(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}
