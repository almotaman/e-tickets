import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SITE_CONFIG, normalizeSiteConfig } from '../shared/siteConfig.ts';
import {
  handleSuperadminRequest,
  loadSiteConfig,
  parseExtraSuperadminEmails,
} from './superadmin.ts';

test('parseExtraSuperadminEmails trims and lowercases comma-separated allowlist', () => {
  const parsed = parseExtraSuperadminEmails(' Alice@Example.com , , bob@zahya.tech ');
  assert.equal(parsed.size, 2);
  assert.equal(parsed.has('alice@example.com'), true);
  assert.equal(parsed.has('bob@zahya.tech'), true);
});

test('handleSuperadminRequest rejects unauthenticated callers with HTTP 401', async () => {
  const mockDb = {} as unknown as D1Database;
  const req = new Request('https://www.zahya.tech/api/superadmin/overview', { method: 'GET' });
  const res = await handleSuperadminRequest(
    req,
    { DB: mockDb },
    '/api/superadmin/overview',
    'GET',
    async () => {},
  );
  assert.equal(res.status, 401);
});

test('normalizeSiteConfig sanitizes inputs safely and loadSiteConfig falls back to defaults', async () => {
  const normalized = normalizeSiteConfig({
    brandName: '  Zahya Deluxe  ',
    brandLogoUrl: 'javascript:alert(1)',
    accentColor: 'not-a-color',
    heroTitle: '',
    heroHighlight: 'booked fast.',
  });
  assert.equal(normalized.brandName, 'Zahya Deluxe');
  assert.equal(normalized.brandLogoUrl, '');
  assert.equal(normalized.accentColor, DEFAULT_SITE_CONFIG.accentColor);
  assert.equal(normalized.heroTitle, DEFAULT_SITE_CONFIG.heroTitle);
  assert.equal(normalized.heroHighlight, 'booked fast.');

  const validLogo = normalizeSiteConfig({
    brandLogoUrl: '/api/media/m_abcdef123456',
    accentColor: '#1a2b3c',
  });
  assert.equal(validLogo.brandLogoUrl, '/api/media/m_abcdef123456');
  assert.equal(validLogo.accentColor, '#1a2b3c');

  const emptyDb = {
    prepare() {
      return {
        async first() {
          return null;
        },
      };
    },
  } as unknown as D1Database;
  const fallback = await loadSiteConfig(emptyDb);
  assert.equal(fallback.brandName, DEFAULT_SITE_CONFIG.brandName);

  const customDb = {
    prepare() {
      return {
        async first() {
          return { config_json: JSON.stringify({ brandName: 'Custom Zahya' }) };
        },
      };
    },
  } as unknown as D1Database;
  const loaded = await loadSiteConfig(customDb);
  assert.equal(loaded.brandName, 'Custom Zahya');

  const unauthSave = await handleSuperadminRequest(
    new Request('https://www.zahya.tech/api/superadmin/site-config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brandName: 'Hacked' }),
    }),
    { DB: emptyDb },
    '/api/superadmin/site-config',
    'PUT',
    async () => {},
  );
  assert.equal(unauthSave.status, 401);
});
