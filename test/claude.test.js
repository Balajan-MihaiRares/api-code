'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildRequest, contentForReplay, buildMessages } = require('../src/main/claude');

test('request uses adaptive thinking, effort, caching and fallbacks', () => {
  const p = buildRequest({ model: 'claude-opus-5-5', effort: 'high', messages: [] });
  assert.strictEqual(p.model, 'claude-opus-5-5');
  assert.deepStrictEqual(p.thinking, { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
  assert.deepStrictEqual(p.output_config, { effort: 'high' });
  assert.deepStrictEqual(p.cache_control, { type: 'ephemeral' });
  assert.strictEqual(p.fallbacks, 'default');
  assert.ok(p.betas.includes('server-side-fallback-2026-07-01'));
  assert.ok(p.betas.includes('thinking-binding-controls-2026-08-01'));
  assert.strictEqual(p.temperature, undefined);
});

test('Haiku gets no fallbacks (not supported there)', () => {
  const p = buildRequest({ model: 'claude-haiku-5-5', messages: [] });
  assert.strictEqual(p.fallbacks, undefined);
  assert.ok(!p.betas.includes('server-side-fallback-2026-07-01'));
});

test('unknown model falls back to the default', () => {
  assert.strictEqual(buildRequest({ model: 'nope', messages: [] }).model, 'claude-opus-5-5');
});

test('replay keeps thinking blocks untouched when there is no fallback', () => {
  const content = [{ type: 'thinking', thinking: 'x', signature: 's' }, { type: 'text', text: 'hi' }];
  assert.deepStrictEqual(contentForReplay(content), content);
});

test('replay drops thinking before the last fallback block but keeps the block', () => {
  const content = [
    { type: 'thinking', thinking: 'a', signature: 's1' },
    { type: 'text', text: 'partial' },
    { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-4-8' } },
    { type: 'thinking', thinking: 'b', signature: 's2' },
    { type: 'text', text: 'rest' },
  ];
  assert.deepStrictEqual(contentForReplay(content).map((b) => b.type), ['text', 'fallback', 'thinking', 'text']);
});

test('buildMessages strips app-only fields', () => {
  const msgs = buildMessages([
    { role: 'user', content: [{ type: 'text', text: 'hi' }], text: 'hi', attachments: [], at: 1 },
    { role: 'assistant', content: [{ type: 'text', text: 'yo' }], model: 'm', cost: 1 },
  ]);
  assert.deepStrictEqual(msgs, [
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'yo' }] },
  ]);
});

test('keys from another provider get requests with only long-standing options', () => {
  const { buildCompatRequest, buildRequest } = require('../src/main/claude');
  const tools = [{ name: 'write_file', eager_input_streaming: true, input_schema: { type: 'object' } }, { type: 'web_search_20260318', name: 'web_search' }];
  const p = buildRequest({ model: 'claude-opus-5-5', effort: 'high', system: 'Hi', messages: [{ role: 'user', content: 'x' }], tools, compat: true });
  assert.strictEqual(p.betas, undefined);
  assert.strictEqual(p.fallbacks, undefined);
  assert.strictEqual(p.cache_control, undefined);
  assert.deepStrictEqual(p.thinking, { type: 'adaptive', display: 'summarized' });
  assert.deepStrictEqual(p.output_config, { effort: 'high' });
  assert.deepStrictEqual(p.tools, [{ name: 'write_file', input_schema: { type: 'object' } }]);
  assert.strictEqual(p.system[0].cache_control.type, 'ephemeral');
  const old = buildCompatRequest({ model: 'claude-sonnet-4-5', system: 'Hi', messages: [] });
  assert.strictEqual(old.model, 'claude-sonnet-4-5');
  assert.strictEqual(old.thinking, undefined);
  assert.strictEqual(old.output_config, undefined);
});
