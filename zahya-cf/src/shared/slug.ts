export const STORE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;

export const RESERVED_STORE_SLUGS = new Set([
  'api',
  'admin',
  'superadmin',
  'signup',
  'login',
  'my-bookings',
  'check-in',
  'join',
  'privacy',
  'terms',
  'docs',
  'assets',
  'mcp',
  'oauth',
  's',
  'webhooks',
  'health',
  'track',
]);

const ARABIC_CHAR_MAP: Record<string, string> = {
  أ: 'a',
  إ: 'a',
  آ: 'a',
  ا: 'a',
  ٱ: 'a',
  ء: 'a',
  ع: 'a',
  ب: 'b',
  ت: 't',
  ط: 't',
  ث: 'th',
  ج: 'g',
  ح: 'h',
  ه: 'h',
  خ: 'kh',
  د: 'd',
  ض: 'd',
  ذ: 'z',
  ز: 'z',
  ظ: 'z',
  ر: 'r',
  س: 's',
  ص: 's',
  ش: 'sh',
  غ: 'gh',
  ف: 'f',
  ق: 'q',
  ك: 'k',
  ل: 'l',
  م: 'm',
  ن: 'n',
  و: 'o',
  ؤ: 'w',
  ي: 'y',
  ى: 'y',
  ئ: 'y',
  ة: 'a',
};

function transliterateArabic(input: string): string {
  // Strip Arabic tashkeel / diacritics & tatweel
  const stripped = input.replace(/[\u0640\u064B-\u065F\u0670]/g, '');
  let out = '';
  for (const ch of stripped) {
    if (ch in ARABIC_CHAR_MAP) {
      out += ARABIC_CHAR_MAP[ch];
    } else {
      out += ch;
    }
  }
  return out;
}

export function formatStoreSlugBase(rawName: string): string {
  const digitsNormalized = String(rawName ?? '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

  const transliterated = transliterateArabic(digitsNormalized);
  const ascii = transliterated
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  let base = ascii.slice(0, 42).replace(/-+$/g, '');
  if (!base) {
    base = 'studio';
  }
  if (base.length < 2 || RESERVED_STORE_SLUGS.has(base)) {
    base = `${base}-store`.slice(0, 48).replace(/-+$/g, '');
  }
  return base;
}
