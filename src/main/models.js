'use strict';

// The models offered in the picker, with their prices in US dollars per
// million tokens. Prices are Anthropic's published first-party API rates
// (December 2026). The spend counter uses them, so it is an estimate: the
// Claude Console's billing page is the real source of truth.
//
// cacheWrite is the 5-minute cache write price, cacheRead the cache hit price.
const MODELS = [
  {
    id: 'claude-opus-5-5',
    name: 'Opus 5.5',
    blurb: 'Smartest for everyday work',
    price: { input: 4.0, output: 20.0, cacheWrite: 5.0, cacheRead: 0.2 },
    fallbacks: true,
  },
  {
    id: 'claude-sonnet-5-5',
    name: 'Sonnet 5.5',
    blurb: 'Fast and capable, half the price',
    price: { input: 2.0, output: 10.0, cacheWrite: 2.5, cacheRead: 0.1 },
    fallbacks: true,
  },
  {
    id: 'claude-haiku-5-5',
    name: 'Haiku 5.5',
    blurb: 'Fastest and cheapest, for quick questions',
    // Haiku 5.5 rates are for prompts up to 100K tokens; longer prompts are
    // billed at 5x. See costForUsage.
    price: { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
    longPrompt: { threshold: 100_000, multiplier: 5 },
    fallbacks: false,
  },
  {
    id: 'claude-fable-5-2',
    name: 'Fable 5.2',
    blurb: 'Most capable, for the hardest problems (2x Opus price)',
    price: { input: 8.0, output: 40.0, cacheWrite: 10.0, cacheRead: 0.2 },
    fallbacks: true,
  },
];

const DEFAULT_MODEL = 'claude-opus-5-5';

// "Thinking effort" levels shown in the UI, mapped to the API's effort values.
const EFFORTS = [
  { id: 'low', name: 'Quick', blurb: 'Short thinking, lowest cost' },
  { id: 'medium', name: 'Balanced', blurb: 'Good for most things' },
  { id: 'high', name: 'Deep', blurb: 'Thinks longer on hard problems' },
];

const DEFAULT_EFFORT = 'medium';

function findModel(id) {
  if (!id) return undefined;
  // The API may answer with a model id we did not ask for (a fallback model).
  return MODELS.find((m) => m.id === id) || MODELS.find((m) => id.startsWith(m.id));
}

// Price of one response, in dollars, from its `usage` object.
// Unknown models are priced as Opus 5.5 so the counter never under-reports to zero.
function costForUsage(modelId, usage) {
  if (!usage) return 0;
  const model = findModel(modelId) || findModel(DEFAULT_MODEL);
  const p = model.price;
  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  const cacheRead = usage.cache_read_input_tokens || 0;
  let mult = 1;
  if (model.longPrompt && input + cacheWrite + cacheRead > model.longPrompt.threshold) {
    mult = model.longPrompt.multiplier;
  }
  const dollars =
    (input * p.input + output * p.output + cacheWrite * p.cacheWrite + cacheRead * p.cacheRead) / 1_000_000;
  return dollars * mult;
}

module.exports = { MODELS, DEFAULT_MODEL, EFFORTS, DEFAULT_EFFORT, findModel, costForUsage };
