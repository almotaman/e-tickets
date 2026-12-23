import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAiConnectTargets } from './aiConnect.ts';

test('buildAiConnectTargets constructs Step 1-2-3 setup targets for Claude, ChatGPT, and Gemini', () => {
  const mcpUrl = 'https://www.zahya.tech/mcp';
  const targets = buildAiConnectTargets(mcpUrl, 'MELANIN');
  assert.equal(targets.length, 3);

  for (const target of targets) {
    assert.equal(target.steps.length, 3);
    assert.ok(target.samplePrompts.length >= 2);
  }

  const claude = targets.find((t) => t.id === 'claude');
  assert.ok(claude);
  const parsed = new URL(claude.href);
  assert.equal(parsed.origin + parsed.pathname, 'https://claude.ai/settings/connectors');
  assert.equal(parsed.searchParams.get('modal'), 'add-custom-connector');
  assert.equal(parsed.searchParams.get('connectorName'), 'Zahya — MELANIN');
  assert.equal(parsed.searchParams.get('connectorUrl'), mcpUrl);

  const chatgpt = targets.find((t) => t.id === 'chatgpt');
  assert.equal(chatgpt?.href, 'https://chatgpt.com/#settings/Apps');

  const gemini = targets.find((t) => t.id === 'gemini');
  assert.equal(gemini?.href, 'https://gemini.google.com/apps');
});
