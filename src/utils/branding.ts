const CACHED_SYSTEM_SETTINGS_KEY = 'cb_cached_system_settings_v1';
const CACHED_LOGO_DATAURL_KEY = 'cb_cached_logo_dataurl_v1';
export const DEFAULT_BAZAAR_NAME = 'إدارة المبيعات والمخزون';

let memoryBazaarName: string | null = null;
let memoryLogoCache: { url: string; dataUrl: string } | null = null;

function readServerInjectedSystemName(): string {
  try {
    if (typeof window !== 'undefined' && window.__SERVER_SYSTEM_SETTINGS__?.system_name) {
      const injected = window.__SERVER_SYSTEM_SETTINGS__.system_name.trim();
      if (injected) return injected;
    }
  } catch {
    // ignore
  }
  return '';
}

export function setActiveBazaarName(name: string | null | undefined): void {
  const cleaned = typeof name === 'string' ? name.trim() : '';
  memoryBazaarName = cleaned || DEFAULT_BAZAAR_NAME;
}

export function getActiveBazaarName(overrideName?: string | null): string {
  const explicit = typeof overrideName === 'string' ? overrideName.trim() : '';
  if (explicit) return explicit;
  if (memoryBazaarName && memoryBazaarName.trim()) return memoryBazaarName.trim();
  const injected = readServerInjectedSystemName();
  if (injected) return injected;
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

export function getBrandFileSlug(overrideName?: string | null): string {
  const raw = getActiveBazaarName(overrideName)
    .trim()
    .replace(/[\s/\\:*?"<>|]+/g, '-')
    .replace(/[^\w\u0600-\u06FF-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return raw || 'store';
}

export function syncDocumentBrandingMeta(name: string | null | undefined): void {
  if (typeof document === 'undefined') return;
  const resolved = (typeof name === 'string' ? name.trim() : '') || getActiveBazaarName();
  const isNeutral = !resolved || resolved === DEFAULT_BAZAAR_NAME;
  const fullTitle = isNeutral ? 'نظام إدارة المبيعات والمخزون' : `${resolved} — نظام إدارة المبيعات والمخزون`;
  const fullDesc = isNeutral
    ? 'تطبيق ويب متجاوب لإدارة المبيعات والمخزون في الوقت الفعلي بعملات مستقلة وصلاحيات هرمية.'
    : `تطبيق ويب متجاوب لإدارة مبيعات ومخزون ${resolved} في الوقت الفعلي بعملات مستقلة وصلاحيات هرمية.`;

  document.title = fullTitle;

  const setMeta = (selector: string, content: string) => {
    const el = document.querySelector<HTMLMetaElement>(selector);
    if (el) el.content = content;
  };
  setMeta('meta[name="apple-mobile-web-app-title"]', isNeutral ? 'إدارة المبيعات' : resolved);
  setMeta('meta[name="description"]', fullDesc);
  setMeta('meta[property="og:title"]', fullTitle);
  setMeta('meta[property="og:description"]', fullDesc);
}

export function hasCachedSystemSettingsInStorage(): boolean {
  try {
    if (typeof window !== 'undefined' && window.__SERVER_SYSTEM_SETTINGS__?.system_name) {
      return true;
    }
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

export interface ThemeColorConfig {
  theme_primary_color: string;
  theme_accent_color: string;
  theme_bg_color: string;
  invoice_primary_color: string;
  invoice_accent_color: string;
}

export const DEFAULT_THEME_COLORS: ThemeColorConfig = {
  theme_primary_color: '#132238',
  theme_accent_color: '#C89B3C',
  theme_bg_color: '#F6F5F0',
  invoice_primary_color: '#132238',
  invoice_accent_color: '#C89B3C',
};

export interface ThemePalettePreset {
  id: string;
  name: string;
  description: string;
  colors: ThemeColorConfig;
}

export const THEME_PRESETS: ThemePalettePreset[] = [
  {
    id: 'cleopatra-classic',
    name: 'الأزرق الملكي والذهبي (الافتراضي)',
    description: 'الهوية الكلاسيكية الفاخرة الافتراضية',
    colors: { ...DEFAULT_THEME_COLORS },
  },
  {
    id: 'emerald-gold',
    name: 'الأخضر الزمردي والذهبي',
    description: 'طابع فرعوني هادئ وواضح للقراءة',
    colors: {
      theme_primary_color: '#064E3B',
      theme_accent_color: '#D4A039',
      theme_bg_color: '#F3F7F4',
      invoice_primary_color: '#064E3B',
      invoice_accent_color: '#D4A039',
    },
  },
  {
    id: 'burgundy-sand',
    name: 'العنابي الملكي والرملي',
    description: 'فخامة شرقية دافئة للتطبيق والفواتير',
    colors: {
      theme_primary_color: '#5B1A2B',
      theme_accent_color: '#C9964B',
      theme_bg_color: '#FAF5F2',
      invoice_primary_color: '#5B1A2B',
      invoice_accent_color: '#C9964B',
    },
  },
  {
    id: 'obsidian-bronze',
    name: 'الأسود الفحمي والبرونزي',
    description: 'تباين عصري داكن مع لمسات برونزية',
    colors: {
      theme_primary_color: '#18181B',
      theme_accent_color: '#D97706',
      theme_bg_color: '#F4F4F5',
      invoice_primary_color: '#18181B',
      invoice_accent_color: '#D97706',
    },
  },
  {
    id: 'sapphire-copper',
    name: 'الكحلي السماوي والنحاسي',
    description: 'أزرق عميق مريح للعين مع تفاصيل نحاسية',
    colors: {
      theme_primary_color: '#0F3D5E',
      theme_accent_color: '#C87D32',
      theme_bg_color: '#F2F6FA',
      invoice_primary_color: '#0F3D5E',
      invoice_accent_color: '#C87D32',
    },
  },
  {
    id: 'plum-champagne',
    name: 'الأرجواني الداكن والشامبين',
    description: 'أناقة مميزة للهدايا والتحف والبازارات',
    colors: {
      theme_primary_color: '#3B1D5E',
      theme_accent_color: '#D4A753',
      theme_bg_color: '#F6F3FA',
      invoice_primary_color: '#3B1D5E',
      invoice_accent_color: '#D4A753',
    },
  },
];

let memoryThemeColors: ThemeColorConfig | null = null;

function isValidHex(val: unknown): val is string {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim());
}

function normalizeHex(val: unknown, fallback: string): string {
  return isValidHex(val) ? val.trim().toUpperCase() : fallback;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function getContrastTextColor(bgHex: string, darkText = '#132238'): string {
  try {
    return getRelativeLuminance(bgHex) > 0.36 ? darkText : '#FFFFFF';
  } catch {
    return '#FFFFFF';
  }
}

export function mixHex(hexA: string, hexB: string, weightA: number): string {
  try {
    const a = hexToRgb(hexA);
    const b = hexToRgb(hexB);
    const w = Math.max(0, Math.min(1, weightA));
    const r = Math.round(a.r * w + b.r * (1 - w));
    const g = Math.round(a.g * w + b.g * (1 - w));
    const bl = Math.round(a.b * w + b.b * (1 - w));
    return `#${[r, g, bl].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  } catch {
    return hexA;
  }
}

export function resolveThemeColors(
  partial?: Partial<{
    theme_primary_color?: string | null;
    theme_accent_color?: string | null;
    theme_bg_color?: string | null;
    invoice_primary_color?: string | null;
    invoice_accent_color?: string | null;
  }> | null
): ThemeColorConfig {
  const themePrimary = normalizeHex(
    partial?.theme_primary_color,
    DEFAULT_THEME_COLORS.theme_primary_color
  );
  const themeAccent = normalizeHex(
    partial?.theme_accent_color,
    DEFAULT_THEME_COLORS.theme_accent_color
  );
  const themeBg = normalizeHex(partial?.theme_bg_color, DEFAULT_THEME_COLORS.theme_bg_color);
  const invoicePrimary = normalizeHex(partial?.invoice_primary_color, themePrimary);
  const invoiceAccent = normalizeHex(partial?.invoice_accent_color, themeAccent);

  return {
    theme_primary_color: themePrimary,
    theme_accent_color: themeAccent,
    theme_bg_color: themeBg,
    invoice_primary_color: invoicePrimary,
    invoice_accent_color: invoiceAccent,
  };
}

export function getActiveThemeColors(): ThemeColorConfig {
  if (memoryThemeColors) return memoryThemeColors;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(CACHED_SYSTEM_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ThemeColorConfig>;
        return resolveThemeColors(parsed);
      }
    }
  } catch {
    // ignore storage read error
  }
  return { ...DEFAULT_THEME_COLORS };
}

export function getActiveInvoiceColors(): {
  primary: string;
  onPrimary: string;
  accent: string;
  accentLight: string;
  badgeBg: string;
  softBg: string;
} {
  const theme = getActiveThemeColors();
  const primary = theme.invoice_primary_color;
  const accent = theme.invoice_accent_color;
  const onPrimary = getContrastTextColor(primary, '#0F172A');
  const accentLight =
    getRelativeLuminance(primary) > 0.36
      ? mixHex(accent, '#0F172A', 0.65)
      : mixHex(accent, '#FFFFFF', 0.68);
  const badgeBg =
    getRelativeLuminance(primary) > 0.36
      ? mixHex(primary, '#0F172A', 0.85)
      : mixHex(primary, '#FFFFFF', 0.86);
  const softBg = mixHex(theme.theme_bg_color, '#FFFFFF', 0.55);
  return { primary, onPrimary, accent, accentLight, badgeBg, softBg };
}

export function applySystemThemeColors(
  partial?: Partial<{
    theme_primary_color?: string | null;
    theme_accent_color?: string | null;
    theme_bg_color?: string | null;
    invoice_primary_color?: string | null;
    invoice_accent_color?: string | null;
  }> | null
): ThemeColorConfig {
  const resolved = resolveThemeColors(partial);
  memoryThemeColors = resolved;

  if (typeof document !== 'undefined') {
    const rootStyle = document.documentElement.style;
    const primary = resolved.theme_primary_color;
    const accent = resolved.theme_accent_color;
    const bg = resolved.theme_bg_color;

    const primaryHover = mixHex(primary, '#FFFFFF', 0.88);
    const primaryInk =
      getRelativeLuminance(primary) > 0.38 ? mixHex(primary, '#0F172A', 0.3) : primary;
    const onPrimary = getContrastTextColor(primary, '#0F172A');
    const accentHover = mixHex(accent, '#000000', 0.88);
    const accentLight =
      getRelativeLuminance(primary) > 0.36
        ? mixHex(accent, '#0F172A', 0.6)
        : mixHex(accent, '#FFFFFF', 0.7);
    const onAccent = getContrastTextColor(accent, '#132238');
    const surfaceSoft = mixHex(bg, '#FFFFFF', 0.55);

    rootStyle.setProperty('--cb-primary', primary);
    rootStyle.setProperty('--cb-primary-hover', primaryHover);
    rootStyle.setProperty('--cb-ink', primaryInk);
    rootStyle.setProperty('--cb-on-primary', onPrimary);
    rootStyle.setProperty('--cb-accent', accent);
    rootStyle.setProperty('--cb-accent-hover', accentHover);
    rootStyle.setProperty('--cb-accent-light', accentLight);
    rootStyle.setProperty('--cb-on-accent', onAccent);
    rootStyle.setProperty('--cb-bg', bg);
    rootStyle.setProperty('--cb-surface-soft', surfaceSoft);
    rootStyle.setProperty('--cb-invoice-primary', resolved.invoice_primary_color);
    rootStyle.setProperty('--cb-invoice-accent', resolved.invoice_accent_color);

    const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.content = primary;
    }
  }

  return resolved;
}
