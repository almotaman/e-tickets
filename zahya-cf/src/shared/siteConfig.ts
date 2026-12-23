import type { SiteConfig } from './types.ts';

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  brandName: 'Zahya',
  brandLogoUrl: '',
  browserTitle: 'Zahya — Appointments, Services & Bookings',
  accentColor: '#8b5e68',
  headerCtaLabel: 'Create free page',
  heroEyebrow: 'Appointments, services & rentals',
  heroTitle: 'Every appointment,',
  heroHighlight: 'booked smoothly.',
  heroSubtitle:
    'Discover local salons, beauty studios, clinics, photographers, and rental stores — browse clickable lookbooks, pick real slots, and get your check-in pass.',
  heroPrimaryCta: 'Find a business',
  heroSecondaryCta: 'Launch your store free',
  directoryEyebrow: 'Directory',
  directoryTitle: 'Featured studios & stores',
  feature1Title: 'Shoppable lookbooks',
  feature1Desc: 'Link services to portfolio photos so clients tap any photo and book that exact look.',
  feature2Title: 'Real slot conflict protection',
  feature2Desc: 'Live open hours, multi-service durations, buffer time, and EGP / SDG dual pricing.',
  feature3Title: 'Deposit & check-in QR',
  feature3Desc: 'Optional receipt screenshot upload, instant WhatsApp confirmation draft, and QR pass.',
  footerText: 'Zahya Lite · Cloudflare Workers & D1',
};

function cleanText(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function cleanColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : fallback;
}

function cleanLogoUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return '';
  if (/^\/api\/media\/[A-Za-z0-9_-]{8,64}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? trimmed : '';
  } catch {
    return '';
  }
}

export function normalizeSiteConfig(raw: unknown): SiteConfig {
  const input =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    brandName: cleanText(input.brandName, DEFAULT_SITE_CONFIG.brandName, 50),
    brandLogoUrl: cleanLogoUrl(input.brandLogoUrl),
    browserTitle: cleanText(input.browserTitle, DEFAULT_SITE_CONFIG.browserTitle, 110),
    accentColor: cleanColor(input.accentColor, DEFAULT_SITE_CONFIG.accentColor),
    headerCtaLabel: cleanText(input.headerCtaLabel, DEFAULT_SITE_CONFIG.headerCtaLabel, 40),
    heroEyebrow: cleanText(input.heroEyebrow, DEFAULT_SITE_CONFIG.heroEyebrow, 80),
    heroTitle: cleanText(input.heroTitle, DEFAULT_SITE_CONFIG.heroTitle, 90),
    heroHighlight: cleanText(input.heroHighlight, DEFAULT_SITE_CONFIG.heroHighlight, 90),
    heroSubtitle: cleanText(input.heroSubtitle, DEFAULT_SITE_CONFIG.heroSubtitle, 320),
    heroPrimaryCta: cleanText(input.heroPrimaryCta, DEFAULT_SITE_CONFIG.heroPrimaryCta, 40),
    heroSecondaryCta: cleanText(input.heroSecondaryCta, DEFAULT_SITE_CONFIG.heroSecondaryCta, 40),
    directoryEyebrow: cleanText(input.directoryEyebrow, DEFAULT_SITE_CONFIG.directoryEyebrow, 50),
    directoryTitle: cleanText(input.directoryTitle, DEFAULT_SITE_CONFIG.directoryTitle, 90),
    feature1Title: cleanText(input.feature1Title, DEFAULT_SITE_CONFIG.feature1Title, 70),
    feature1Desc: cleanText(input.feature1Desc, DEFAULT_SITE_CONFIG.feature1Desc, 200),
    feature2Title: cleanText(input.feature2Title, DEFAULT_SITE_CONFIG.feature2Title, 70),
    feature2Desc: cleanText(input.feature2Desc, DEFAULT_SITE_CONFIG.feature2Desc, 200),
    feature3Title: cleanText(input.feature3Title, DEFAULT_SITE_CONFIG.feature3Title, 70),
    feature3Desc: cleanText(input.feature3Desc, DEFAULT_SITE_CONFIG.feature3Desc, 200),
    footerText: cleanText(input.footerText, DEFAULT_SITE_CONFIG.footerText, 100),
  };
}

export const SITE_CONFIG_FIELD_LABELS: Record<keyof SiteConfig, string> = {
  brandName: 'Brand Name',
  brandLogoUrl: 'Brand Logo',
  browserTitle: 'Browser Tab Title',
  accentColor: 'Brand Accent Color',
  headerCtaLabel: 'Header CTA Button',
  heroEyebrow: 'Hero Eyebrow',
  heroTitle: 'Hero Headline',
  heroHighlight: 'Hero Italic Highlight',
  heroSubtitle: 'Hero Description',
  heroPrimaryCta: 'Hero Primary Button',
  heroSecondaryCta: 'Hero Secondary Button',
  directoryEyebrow: 'Directory Eyebrow',
  directoryTitle: 'Directory Heading',
  feature1Title: 'Feature 1 Title',
  feature1Desc: 'Feature 1 Description',
  feature2Title: 'Feature 2 Title',
  feature2Desc: 'Feature 2 Description',
  feature3Title: 'Feature 3 Title',
  feature3Desc: 'Feature 3 Description',
  footerText: 'Footer Text',
};
