import assert from 'node:assert/strict';
import test from 'node:test';
import { formatStoreSlugBase, STORE_SLUG_PATTERN } from './slug.ts';

test('formatStoreSlugBase handles underscores, uppercase, punctuation, accents, Arabic, short and reserved names', () => {
  assert.equal(formatStoreSlugBase('rashma_piercings'), 'rashma-piercings');
  assert.equal(formatStoreSlugBase('MELANIN'), 'melanin');
  assert.equal(formatStoreSlugBase('MOTAMAN dental clinic'), 'motaman-dental-clinic');
  assert.equal(formatStoreSlugBase("Noura's Beauty & Spa!"), 'nouras-beauty-and-spa');
  assert.equal(formatStoreSlugBase('Café Élégance'), 'cafe-elegance');
  assert.equal(formatStoreSlugBase('صالون نورا'), 'salon-nora');
  assert.equal(formatStoreSlugBase('admin'), 'admin-store');
  assert.equal(formatStoreSlugBase('join'), 'join-store');
  assert.equal(formatStoreSlugBase('X'), 'x-store');
  assert.equal(formatStoreSlugBase('!!!'), 'studio');
  assert.equal(formatStoreSlugBase('AB'), 'ab');

  for (const sample of ['rashma_piercings', 'MELANIN', 'admin', 'X', 'AB', 'صالون نورا', 'Café Élégance']) {
    const slug = formatStoreSlugBase(sample);
    assert.ok(STORE_SLUG_PATTERN.test(slug), `Slug "${slug}" failed STORE_SLUG_PATTERN`);
  }
});
