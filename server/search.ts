const ARABIC_INDIC_DIGITS = /[\u0660-\u0669]/g;
const EXTENDED_ARABIC_DIGITS = /[\u06F0-\u06F9]/g;
const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const ARABIC_TATWEEL = /\u0640/g;
const INVISIBLE_MARKS = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

export function toAsciiDigits(input: string): string {
  if (!input) return '';
  return input
    .replace(ARABIC_INDIC_DIGITS, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(EXTENDED_ARABIC_DIGITS, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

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

export function normalizeCategoryName(input: string | null | undefined): string {
  const cleaned = String(input ?? '').trim();
  return cleaned.length > 0 ? cleaned : 'عام';
}

export function matchesCategory(selectedCategory: string, itemCategory: string | null | undefined): boolean {
  const sel = selectedCategory.trim();
  if (!sel || sel === 'ALL') return true;
  return normalizeSearchText(normalizeCategoryName(sel)) === normalizeSearchText(normalizeCategoryName(itemCategory));
}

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
