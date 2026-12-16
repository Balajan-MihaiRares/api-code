'use strict';

const Anthropic = require('@anthropic-ai/sdk');
const { findModel, costForUsage, DEFAULT_MODEL, DEFAULT_EFFORT } = require('./models');

const SYSTEM_PROMPT = [
  'You are a helpful, friendly assistant inside Kite, a private desktop chat app.',
  'The people using you are not programmers, so explain technical things in plain words',
  'unless they ask for detail. Use Markdown for structure when it helps readability.',
].join(' ');

// Block types we are allowed to echo back before a `fallback` boundary.
const KEEP_BEFORE_FALLBACK = new Set(['text', 'fallback', 'server_tool_use', 'web_search_tool_result', 'web_fetch_tool_result']);

// Make an assistant message's content safe to send back on the next turn.
//
// We normally echo the content exactly as the API returned it (thinking
// blocks included): the API needs them unchanged, and silently drops any a
// different model can't read. The one rule we must apply ourselves: after a
// mid-answer model fallback, thinking/tool blocks that appear *before* the last
// `fallback` block must be left out, while the `fallback` block stays in place.
function contentForReplay(content) {
  if (!Array.isArray(content)) return content;
  let lastFallback = -1;
  content.forEach((b, i) => {
    if (b && b.type === 'fallback') lastFallback = i;
  });
  const out = [];
  content.forEach((b, i) => {
    if (i < lastFallback && !KEEP_BEFORE_FALLBACK.has(b.type)) return;
    out.push(b);
  });
  // The API rejects an assistant message with no content at all.
  return out.length ? out : [{ type: 'text', text: '(no reply)' }];
}

// Turn the stored conversation into the `messages` array for the API.
// Also makes sure every tool call has an answer: if a task was stopped
// between Claude asking for a tool and the tool finishing, a "stopped"
// result is added so the conversation stays valid.
function buildMessages(storedMessages) {
  const out = [];
  storedMessages.forEach((m, i) => {
    if (m.role === 'assistant') {
      const content = contentForReplay(m.content);
      out.push({ role: 'assistant', content });
      const ids = (Array.isArray(content) ? content : []).filter((b) => b.type === 'tool_use').map((b) => b.id);
      if (ids.length) {
        const next = storedMessages[i + 1];
        const answered = new Set(
          next && next.role === 'user' && Array.isArray(next.content)
            ? next.content.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id)
            : []
        );
        const missing = ids.filter((id) => !answered.has(id));
        if (missing.length) {
          out.push({
            role: 'user',
            content: missing.map((id) => ({ type: 'tool_result', tool_use_id: id, is_error: true, content: 'Stopped by the user before this ran.' })),
          });
        }
      }
      return;
    }
    out.push({ role: 'user', content: m.content });
  });
  return out;
}

function buildRequest({ model, effort, system, messages, tools, container, compat }) {
  if (compat) return buildCompatRequest({ model, effort, system, messages, tools });
  const modelInfo = findModel(model) || findModel(DEFAULT_MODEL);
  const betas = ['thinking-binding-controls-2026-08-01'];
  const params = {
    model: modelInfo.id,
    max_tokens: 64000,
    system: system || SYSTEM_PROMPT,
    messages,
    // Show a readable summary of the model's thinking. "drop_block" keeps a
    // conversation working even if an older thinking block no longer matches
    // (for example after a crash mid-answer), instead of failing with an error.
    thinking: {
      type: 'adaptive',
      display: 'summarized',
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
    },
    output_config: { effort: effort || DEFAULT_EFFORT },
    // Cache the conversation so each new turn re-reads earlier turns at a
    // fraction of the price. This matters a lot on a fixed budget.
    cache_control: { type: 'ephemeral' },
  };
  if (tools && tools.length) params.tools = tools;
  if (container) params.container = container;
  if (modelInfo.fallbacks) {
    // If the model declines a request on safety grounds, let the API retry on a
    // suitable fallback model instead of just stopping.
    betas.push('server-side-fallback-2026-07-01');
    params.fallbacks = 'default';
  }
  params.betas = betas;
  return params;
}

// For keys from another provider (a custom API address). Such services pass
// requests on to Claude but often don't know the newest options, so this
// sends only long-standing ones: no beta features, no server-side tools.
function buildCompatRequest({ model, effort, system, messages, tools }) {
  const known = findModel(model);
  const params = {
    model: known ? known.id : model || DEFAULT_MODEL,
    max_tokens: 32000,
    system: [{ type: 'text', text: system || SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
    messages,
  };
  // Current models think adaptively; older ones the service may offer don't
  // take these options, so leave them out there.
  if (known) {
    params.thinking = { type: 'adaptive', display: 'summarized' };
    params.output_config = { effort: effort || DEFAULT_EFFORT };
  }
  const clientTools = (tools || []).filter((t) => t.input_schema).map(({ eager_input_streaming, ...t }) => t);
  if (clientTools.length) params.tools = clientTools;
  return params;
}

// Plain-language error messages for people who are not programmers.
function friendlyError(err) {
  if (err instanceof Anthropic.AuthenticationError) {
    return 'The API key was not accepted. Open Settings and check that it was pasted in full.';
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return 'This API key is not allowed to use that model. Try another model, or check the key in the Claude Console.';
  }
  if (err instanceof Anthropic.NotFoundError) {
    return 'That model is not available to this API key. Pick a different model.';
  }
  if (err instanceof Anthropic.RateLimitError) {
    return 'Too many requests right now. Wait a minute and try again.';
  }
  if (err instanceof Anthropic.BadRequestError) {
    const msg = (err.error && err.error.error && err.error.error.message) || err.message || '';
    if (/credit balance/i.test(msg)) {
      return 'The API account is out of credit. Add credit in the Claude Console, then try again.';
    }
    return `The request was rejected: ${msg}`;
  }
  if (err instanceof Anthropic.InternalServerError) {
    return 'Claude is having trouble right now (server error). Please try again in a moment.';
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return 'Could not reach Claude. Check your internet connection and try again.';
  }
  if (err instanceof Anthropic.APIError) {
    return `Something went wrong (error ${err.status}). Please try again.`;
  }
  return err && err.message ? err.message : String(err);
}

// Stream one reply. `onEvent` gets small UI events:
//   { type: 'thinking', text }  a piece of the thinking summary
//   { type: 'text', text }      a piece of the answer
//   { type: 'notice', text }    something worth telling the user (fallback, etc.)
// Resolves to { content, model, usage, cost, stopReason } or throws.
async function streamReply({ apiKey, baseURL, model, effort, system, storedMessages, onEvent, signal }) {
  const client = new Anthropic({ apiKey, baseURL, maxRetries: 2 });
  const params = buildRequest({ model, effort, system, messages: buildMessages(storedMessages) });
  const stream = client.beta.messages.stream(params, { signal });

  for await (const event of stream) {
    if (event.type === 'content_block_start' && event.content_block.type === 'fallback') {
      const b = event.content_block;
      onEvent({ type: 'notice', text: `${b.from && b.from.model} declined, so ${b.to && b.to.model} continued the answer.` });
    } else if (event.type === 'content_block_delta') {
      if (event.delta.type === 'text_delta') onEvent({ type: 'text', text: event.delta.text });
      else if (event.delta.type === 'thinking_delta') onEvent({ type: 'thinking', text: event.delta.thinking });
    }
  }

  const message = await stream.finalMessage();
  const cost = costForUsage(message.model, message.usage);
  return {
    content: message.content,
    model: message.model,
    usage: message.usage,
    cost,
    stopReason: message.stop_reason,
  };
}

// Check a key by asking for the model list: free, and fails fast on a bad key.
// Checks the key; returns the model ids it can use when the service lists them.
async function testKey({ apiKey, baseURL }) {
  const client = new Anthropic({ apiKey, baseURL, maxRetries: 1 });
  const page = await client.models.list({ limit: 100 });
  const ids = [];
  for (const m of page.data || []) if (m && typeof m.id === 'string') ids.push(m.id);
  return ids;
}

// Ask a cheap model for a short title for a new conversation.
// `model` is set for keys from another provider, which may not offer Haiku.
async function makeTitle({ apiKey, baseURL, firstMessage, model }) {
  const client = new Anthropic({ apiKey, baseURL, maxRetries: 1 });
  const titleModel = model || 'claude-haiku-5-5';
  const message = await client.messages.create({
    model: titleModel,
    max_tokens: model ? 400 : 60,
    ...(findModel(titleModel) ? { output_config: { effort: 'low' } } : {}),
    system: 'Write a short title (2 to 6 words) for a chat that starts with the user message below. Reply with the title only, no quotes or punctuation at the end.',
    messages: [{ role: 'user', content: firstMessage.slice(0, 2000) }],
  });
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  return {
    title: text.replace(/^["'\s]+|["'.\s]+$/g, '').slice(0, 80) || null,
    cost: costForUsage(message.model, message.usage),
  };
}

module.exports = { streamReply, testKey, makeTitle, friendlyError, buildRequest, buildCompatRequest, buildMessages, contentForReplay, SYSTEM_PROMPT };
