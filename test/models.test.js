'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { costForUsage, findModel, MODELS } = require('../src/main/models');

test('prices a plain Opus 5.5 reply', () => {
  const c = costForUsage('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 });
  assert.strictEqual(c, 24);
});

test('counts cache reads and writes', () => {
  const c = costForUsage('claude-sonnet-5-5', {
    input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000,
  });
  assert.strictEqual(c, 2.6);
});

test('Haiku long prompts cost more', () => {
  const short = costForUsage('claude-haiku-5-5', { input_tokens: 50_000, output_tokens: 0 });
  const long = costForUsage('claude-haiku-5-5', { input_tokens: 200_000, output_tokens: 0 });
  assert.ok(Math.abs(short - 0.005) < 1e-9);
  assert.ok(Math.abs(long - 0.1) < 1e-9);
});

test('unknown model is priced as Opus, never free', () => {
  assert.strictEqual(costForUsage('claude-something-new', { input_tokens: 1_000_000, output_tokens: 0 }), 4);
  assert.strictEqual(costForUsage('claude-opus-5-5', null), 0);
});

test('every model has a full price table', () => {
  for (const m of MODELS) for (const k of ['input', 'output', 'cacheWrite', 'cacheRead']) assert.ok(m.price[k] > 0, `${m.id} ${k}`);
  assert.strictEqual(findModel('claude-opus-5-5').name, 'Opus 5.5');
});
