const ARABIC_INDIC_DIGITS = /[\u0660-\u0669]/g;
const EXTENDED_ARABIC_DIGITS = /[\u06F0-\u06F9]/g;
const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const ARABIC_TATWEEL = /\u0640/g;
const INVISIBLE_MARKS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/**
 * Converts Arabic-Indic (٠-٩) and Persian (۰-۹) digits to standard ASCII digits (0-9).
 */
export function toAsciiDigits(input: string): string {
  if (!input) return '';
  return input
    .replace(ARABIC_INDIC_DIGITS, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_ARABIC_DIGITS, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

/**
 * Normalizes text for resilient Arabic + Latin + numeric search matching:
 * - Converts Arabic-Indic & Persian digits to ASCII
 * - Strips invisible bidi/zero-width marks, diacritics (tashkeel), and tatweel
 * - Unifies common Arabic letter variants (أ/إ/آ/ٱ -> ا, ة -> ه, ى/ئ -> ي, ؤ -> و)
 * - Lowercases and collapses whitespace
 */
export function normalizeSearchText(input: string | number | null | undefined): string {
  if (input === null || input === undefined) return '';
  return toAsciiDigits(String(input))
    .replace(INVISIBLE_MARKS, '')
    .replace(ARABIC_DIACRITICS, '')
    .replace(ARABIC_TATWEEL, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[ىئ]/g, 'ي')
    .replace(/ؤ/g, 'و')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes exact identifiers such as barcodes, QR codes, and SKUs.
 * Strips whitespace & invisible marks and converts Arabic digits to ASCII while preserving symbols.
 */
export function normalizeExactCode(input: string | null | undefined): string {
  if (!input) return '';
  return toAsciiDigits(String(input))
    .replace(INVISIBLE_MARKS, '')
    .trim()
    .toLowerCase();
}

/**
 * Returns a clean display category name (defaults blank values to 'عام').
 */
export function normalizeCategoryName(input: string | null | undefined): string {
  const cleaned = String(input ?? '').trim();
  return cleaned.length > 0 ? cleaned : 'عام';
}

/**
 * Compares two category names using Arabic-tolerant normalization.
 */
export function matchesCategory(selectedCategory: string, itemCategory: string | null | undefined): boolean {
  const sel = selectedCategory.trim();
  if (!sel || sel === 'ALL') return true;
  return normalizeSearchText(normalizeCategoryName(sel)) === normalizeSearchText(normalizeCategoryName(itemCategory));
}

/**
 * Multi-token search matcher.
 * Every whitespace-separated token in `query` must appear somewhere in the combined normalized fields.
 * Strips leading `#` on invoice/order tokens (e.g. `#1001` matches `1001`).
 */
export function matchesSearch(
  query: string,
  ...fields: Array<string | number | null | undefined | ReadonlyArray<string | number | null | undefined>>
): boolean {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return true;

  const tokens = normalizedQuery
    .split(' ')
    .map((t) => (t.startsWith('#') && t.length > 1 ? t.slice(1) : t))
    .filter((t) => t.length > 0);

  if (tokens.length === 0) return true;

  const parts: string[] = [];
  for (const field of fields) {
    if (Array.isArray(field)) {
      for (const sub of field) {
        const n = normalizeSearchText(sub);
        if (n) parts.push(n);
      }
    } else {
      const n = normalizeSearchText(field as string | number | null | undefined);
      if (n) parts.push(n);
    }
  }

  if (parts.length === 0) return false;
  const haystack = parts.join(' ');
  const compactHaystack = haystack.replace(/[\s\-_]/g, '');

  return tokens.every((token) => {
    if (haystack.includes(token)) return true;
    const compactToken = token.replace(/[\s\-_]/g, '');
    return compactToken.length >= 2 && compactHaystack.includes(compactToken);
  });
}
