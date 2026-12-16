const CACHED_SYSTEM_SETTINGS_KEY = 'cb_cached_system_settings_v1';
export const DEFAULT_BAZAAR_NAME = 'بازار كليوباترا';

let memoryBazaarName: string | null = null;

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

export function hasArabicText(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}
