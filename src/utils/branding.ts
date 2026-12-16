const CACHED_SYSTEM_SETTINGS_KEY = 'cb_cached_system_settings_v1';
const CACHED_LOGO_DATAURL_KEY = 'cb_cached_logo_dataurl_v1';
export const DEFAULT_BAZAAR_NAME = 'بازار كليوباترا';

let memoryBazaarName: string | null = null;
let memoryLogoCache: { url: string; dataUrl: string } | null = null;

export function setActiveBazaarName(name: string | null | undefined): void {
  const cleaned = typeof name === 'string' ? name.trim() : '';
  memoryBazaarName = cleaned || DEFAULT_BAZAAR_NAME;
}

export function getActiveBazaarName(overrideName?: string | null): string {
  const explicit = typeof overrideName === 'string' ? overrideName.trim() : '';
  if (explicit) return explicit;
  if (memoryBazaarName && memoryBazaarName.trim()) return memoryBazaarName.trim();
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(CACHED_SYSTEM_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { system_name?: unknown };
        if (typeof parsed?.system_name === 'string' && parsed.system_name.trim()) {
          return parsed.system_name.trim();
        }
      }
    }
  } catch {
    // ignore storage parse failure
  }
  return DEFAULT_BAZAAR_NAME;
}

export function hasCachedSystemSettingsInStorage(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return Boolean(localStorage.getItem(CACHED_SYSTEM_SETTINGS_KEY));
  } catch {
    return false;
  }
}

export function loadCachedLogoDataUrl(expectedLogoUrl?: string | null): string | null {
  if (expectedLogoUrl === null) return null;
  if (memoryLogoCache && (!expectedLogoUrl || memoryLogoCache.url === expectedLogoUrl)) {
    return memoryLogoCache.dataUrl;
  }
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(CACHED_LOGO_DATAURL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { url?: unknown; dataUrl?: unknown };
    if (
      typeof parsed?.url === 'string' &&
      typeof parsed?.dataUrl === 'string' &&
      parsed.dataUrl.startsWith('data:image/')
    ) {
      if (!expectedLogoUrl || parsed.url === expectedLogoUrl) {
        memoryLogoCache = { url: parsed.url, dataUrl: parsed.dataUrl };
        return parsed.dataUrl;
      }
    }
  } catch {
    // ignore storage parse failure
  }
  return null;
}

export function clearCachedLogoDataUrl(): void {
  memoryLogoCache = null;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CACHED_LOGO_DATAURL_KEY);
    }
  } catch {
    // ignore
  }
}

function saveCachedLogoDataUrl(logoUrl: string, dataUrl: string): void {
  memoryLogoCache = { url: logoUrl, dataUrl };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CACHED_LOGO_DATAURL_KEY, JSON.stringify({ url: logoUrl, dataUrl }));
    }
  } catch {
    // ignore storage quota errors
  }
}

async function blobToCompactLogoDataUrl(blob: Blob): Promise<string | null> {
  try {
    if (typeof document !== 'undefined' && typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(blob);
      try {
        const size = 192;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(bitmap, 0, 0, size, size);
          const pngUrl = canvas.toDataURL('image/png');
          if (pngUrl && pngUrl.length <= 160_000) {
            return pngUrl;
          }
          const webpUrl = canvas.toDataURL('image/webp', 0.9);
          if (webpUrl && webpUrl.startsWith('data:image/')) {
            return webpUrl;
          }
        }
      } finally {
        if (typeof bitmap.close === 'function') bitmap.close();
      }
    }
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export async function cacheLogoDataUrlFromBlob(logoUrl: string, blob: Blob): Promise<string | null> {
  if (!logoUrl) return null;
  const dataUrl = await blobToCompactLogoDataUrl(blob);
  if (dataUrl) {
    saveCachedLogoDataUrl(logoUrl, dataUrl);
  }
  return dataUrl;
}

const inflightLogoCaches = new Map<string, Promise<string | null>>();

export async function cacheLogoDataUrlFromUrl(logoUrl: string): Promise<string | null> {
  if (!logoUrl) return null;
  const existing = loadCachedLogoDataUrl(logoUrl);
  if (existing) return existing;

  const inflight = inflightLogoCaches.get(logoUrl);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const res = await fetch(logoUrl, { cache: 'force-cache' });
      if (!res || !res.ok) return null;
      const blob = await res.blob();
      return await cacheLogoDataUrlFromBlob(logoUrl, blob);
    } catch {
      return null;
    } finally {
      inflightLogoCaches.delete(logoUrl);
    }
  })();

  inflightLogoCaches.set(logoUrl, task);
  return task;
}

export function hasArabicText(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}
