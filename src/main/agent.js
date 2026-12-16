'use strict';

// The agent loop. One "task" is everything Claude does after you send a
// message: it may think, write, use tools (files, web search, add-ons,
// skills), look at the results, and carry on until it is done. Plain chat
// is the same loop with no tools.
//
// Each step is saved to the conversation as it happens, so nothing is lost
// if the app is closed mid-task.

const Anthropic = require('@anthropic-ai/sdk');
const { costForUsage } = require('./models');
const { buildRequest, buildMessages } = require('./claude');
const { FILE_TOOLS, runFileTool, validateInput, kindOf } = require('./tools');

const MAX_STEPS = 60; // model calls per task, as a safety net
const MAX_PAUSES = 8;

// ---------- system prompt (frozen per conversation on its first message) ----------

function buildSystemPrompt({ mode, project, skills, alwaysOn, now = new Date(), role, folder, memory, customInstructions }) {
  const parts = [];
  parts.push(
    'You are Claude, working inside Kite, a private desktop app. The people using you are not programmers, ' +
      'so explain things in plain words unless they ask for detail. Use Markdown when it helps.'
  );
  parts.push(`Today is ${now.toDateString()}. The computer runs ${process.platform === 'win32' ? 'Windows' : process.platform}.`);
  if (customInstructions && customInstructions.trim()) {
    parts.push(`<about_the_user>\nWhat the person wants you to know about them and how to answer:\n${customInstructions.trim()}\n</about_the_user>`);
  }
  if (memory && memory.enabled) {
    const lines = [
      '<memory>',
      'Your memory: notes about the person and their work, kept on this computer and shared by all their chats and projects. As of when this chat started:',
      (memory.text || '').trim() || '(empty)',
    ];
    if (memory.writable) {
      lines.push(
        'When you learn something lasting that would help in later chats (who they are, what they are working on, preferences, decisions), ' +
          'save it with remember, briefly and without asking. Do not save passwords, keys or one-off details. ' +
          'Use read_memory for the latest version and update_memory to tidy it or remove things that are no longer true.'
      );
    } else lines.push('You can read the latest version with read_memory. You cannot change it.');
    lines.push('</memory>');
    parts.push(lines.join('\n'));
  }
  if (mode === 'agent') {
    parts.push(
      [
        'Agent mode is on: you can use tools to get things done, not just talk about them.',
        'Work step by step. Look before you change things: read files before editing them.',
        'Before a big or risky change, say briefly what you are about to do.',
        'The person may have to approve file changes and commands; if they decline, respect it and ask what they want instead.',
        'When you finish, give a short summary of what you did and anything they should check.',
      ].join(' ')
    );
  }
  if (project) {
    parts.push(`<project name="${project.name}">`);
    if (project.instructions && project.instructions.trim()) parts.push(`Project instructions from the user:\n${project.instructions.trim()}`);
    parts.push(
      `Project memory (notes kept between chats in this project, as of when this chat started):\n${(project.memory || '').trim() || '(empty)'}\n` +
        'Use read_project_memory for the latest version. When you learn something that later chats in this project should know ' +
        '(a decision, a preference, where things are), save it with update_project_memory. Keep the memory short and organised.'
    );
    const files = Array.isArray(project.knowledge) ? project.knowledge : [];
    if (files.length) {
      parts.push(
        '<project_files>\n' +
          files.map((f) => `<file name="${String(f.name).replace(/"/g, "'")}">\n${f.text}\n</file>`).join('\n') +
          '\n</project_files>'
      );
    }
    parts.push('</project>');
  }
  if (mode === 'agent') {
    if (folder) parts.push(`Working folder on this computer: ${folder}. File tools and commands work inside this folder; paths are relative to it.`);
    else parts.push('No working folder is set for this chat, so file tools are not available. If the person wants you to work with files, ask them to choose a folder with the folder button at the top.');
  }
  if (role === 'coordinator') {
    parts.push(
      [
        'You are the project chat: you keep the overview of this project.',
        'For a piece of work that takes real effort, start a separate thread with start_thread, giving it a clear, self-contained task.',
        'Each thread works on its own and you can check on threads with list_threads and read_thread.',
        'Answer quick questions yourself. Tell the person which threads you started and why.',
      ].join(' ')
    );
  }
  if (skills && skills.length) {
    parts.push(
      'Skills are sets of expert instructions you can load with load_skill when a task matches one. ' +
        'If the person types /name, they want that skill used. Available skills:\n' +
        skills.map((s) => `- ${s.name}: ${s.description || s.title}`).join('\n')
    );
  }
  for (const s of alwaysOn || []) {
    parts.push(`<always_on_skill name="${s.name}">\n${s.body.trim()}\n</always_on_skill>`);
  }
  return parts.join('\n\n');
}

// ---------- tools for one task ----------

const PROJECT_TOOLS = [
  {
    name: 'read_project_memory',
    description: "Read the project's memory: notes shared by every chat in this project.",
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'update_project_memory',
    description: "Replace the project's memory with new text. Read it first and keep what is still true. Keep it under about 2,000 words.",
    input_schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
  },
];

const MEMORY_READ = {
  name: 'read_memory',
  description: 'Read your memory: notes about the person and their work, shared by all their chats and projects.',
  input_schema: { type: 'object', properties: {}, required: [] },
};
const MEMORY_WRITE = [
  {
    name: 'remember',
    description: 'Add a short note to your memory so later chats know it. One fact or preference per note.',
    input_schema: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] },
  },
  {
    name: 'update_memory',
    description: 'Replace your whole memory with new text, to tidy it or remove things that are no longer true. Read it first and keep what is still true.',
    input_schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
  },
];

const SKILL_TOOLS = [
  {
    name: 'load_skill',
    description: 'Load the full instructions of an installed skill by name. Follow them for the current task.',
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'read_skill_file',
    description: 'Read another file that comes with a skill (load_skill lists them).',
    input_schema: { type: 'object', properties: { name: { type: 'string' }, path: { type: 'string' } }, required: ['name', 'path'] },
  },
];

const WEB_TOOLS = [
  { type: 'web_search_20260318', name: 'web_search', max_uses: 10 },
  { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 10 },
];

// What the step list shows for a tool call, in plain words.
function describeTool(name, input = {}) {
  switch (name) {
    case 'list_files':
      return `Looking at files in ${!input.path || input.path === '.' ? 'the folder' : input.path}`;
    case 'read_file':
      return `Reading ${input.path}`;
    case 'search_files':
      return `Searching files for "${input.pattern}"`;
    case 'write_file':
      return `Writing ${input.path}`;
    case 'edit_file':
      return `Editing ${input.path}`;
    case 'run_command':
      return `Running a command`;
    case 'read_memory':
      return 'Reading memory';
    case 'remember':
      return 'Saving to memory';
    case 'update_memory':
      return 'Updating memory';
    case 'read_project_memory':
      return 'Reading project memory';
    case 'update_project_memory':
      return 'Updating project memory';
    case 'load_skill':
      return `Loading the ${input.name} skill`;
    case 'read_skill_file':
      return `Reading ${input.path} from the ${input.name} skill`;
    case 'start_thread':
      return `Starting a thread: ${input.title}`;
    case 'list_threads':
      return 'Checking the threads';
    case 'read_thread':
      return 'Reading a thread';
    default:
      return `Using ${name.replace(/__/, ': ').replace(/_/g, ' ')}`;
  }
}

// ---------- the loop ----------

class TaskStopped extends Error {}

async function runTask(opts) {
  const {
    apiKey,
    baseURL,
    convo,
    model,
    effort,
    mode, // 'chat' | 'agent'
    project, // { id, name, folder, instructions, memory } or null
    skills, // Skills instance
    mcp, // McpManager
    extraTools, // { defs, run(name, input) } for the project chat
    permission, // 'ask' | 'edits' | 'all'
    taskLimit, // dollars; 0 = no limit
    webSearch, // boolean
    signal,
    onEvent,
    requestApproval,
    save,
    addSpend,
    readMemory,
    writeMemory,
    folder, // the folder file tools work in, or null
    memory, // { enabled, writable, read(), write(text) } shared by all chats
    customInstructions,
    compat, // key from another provider: only long-standing API options
  } = opts;

  const client = new Anthropic({ apiKey, baseURL, maxRetries: 2 });
  const agent = mode === 'agent';

  // Tools, in a fixed order so the prompt cache stays warm.
  let tools = [];
  let mcpMap = new Map();
  const skillList = skills ? skills.list().filter((s) => s.enabled) : [];
  if (memory && memory.enabled) {
    tools.push(MEMORY_READ);
    if (memory.writable) tools.push(...MEMORY_WRITE);
  }
  if (agent) {
    if (folder) tools.push(...FILE_TOOLS);
    if (project) tools.push(...PROJECT_TOOLS);
    if (skillList.length) tools.push(...SKILL_TOOLS);
    if (extraTools) tools.push(...extraTools.defs);
    if (mcp) {
      const r = await mcp.toolsForClaude((text) => onEvent({ type: 'notice', text }));
      mcpMap = r.map;
      tools.push(...r.defs);
    }
    if (webSearch && !compat) tools.push(...WEB_TOOLS);
  }
  const toolByName = new Map(tools.filter((t) => t.input_schema).map((t) => [t.name, t]));

  if (!convo.system) {
    const alwaysOn = agent && skills ? skillList.filter((s) => s.alwaysOn).map((s) => skills.load(s.name)).filter(Boolean) : [];
    const memText = memory && memory.enabled ? await memory.read() : '';
    convo.system = buildSystemPrompt({
      mode,
      project,
      skills: agent ? skillList : [],
      alwaysOn,
      role: convo.role,
      folder,
      memory: memory && { enabled: memory.enabled, writable: memory.writable, text: memText },
      customInstructions,
    });
    convo.systemFolder = folder || null;
    convo.systemMode = mode;
    save(convo);
  }

  let taskCost = 0;
  let pauses = 0;
  let parseRetries = 0;
  let allowAll = permission === 'all';
  let allowEdits = permission === 'edits' || allowAll;
  let lastStop = null;

  const push = (msg) => {
    convo.messages.push(msg);
    convo.updatedAt = Date.now();
    save(convo);
    onEvent({ type: 'message', message: msg });
  };

  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal.aborted) throw new TaskStopped();

    const container = convo.container && Date.parse(convo.container.expires_at) > Date.now() + 60_000 ? convo.container.id : undefined;
    const params = buildRequest({ model, effort, system: convo.system, messages: buildMessages(convo.messages), tools, container: compat ? undefined : container, compat });
    onEvent({ type: 'step_start' });

    let message;
    let partialText = '';
    try {
      const stream = client.beta.messages.stream(params, { signal });
      for await (const event of stream) {
        if (event.type === 'content_block_start') {
          const b = event.content_block;
          if (b.type === 'fallback') onEvent({ type: 'notice', text: `${b.from && b.from.model} declined, so ${b.to && b.to.model} continued the answer.` });
          onEvent({ type: 'block_start', index: event.index, block: summarizeBlock(b) });
        } else if (event.type === 'content_block_delta') {
          const d = event.delta;
          if (d.type === 'text_delta') {
            partialText += d.text;
            onEvent({ type: 'text', index: event.index, text: d.text });
          } else if (d.type === 'thinking_delta') onEvent({ type: 'thinking', index: event.index, text: d.thinking });
          else if (d.type === 'input_json_delta') onEvent({ type: 'input_delta', index: event.index, size: d.partial_json.length });
        }
      }
      message = await stream.finalMessage();
      parseRetries = 0;
    } catch (err) {
      if (signal.aborted) {
        if (partialText) push({ role: 'assistant', content: [{ type: 'text', text: partialText }], model, stopped: true, at: Date.now() });
        throw new TaskStopped();
      }
      // A tool input that could not be read, or a dropped connection: try the step again.
      if (!(err instanceof Anthropic.APIError) && parseRetries++ < 2) {
        onEvent({ type: 'notice', text: 'The connection hiccupped, trying that step again.' });
        continue;
      }
      throw err;
    }

    const cost = costForUsage(message.model, message.usage);
    taskCost += cost;
    addSpend(cost);
    if (message.container && message.container.id) convo.container = { id: message.container.id, expires_at: message.container.expires_at };
    lastStop = message.stop_reason;
    push({ role: 'assistant', content: message.content, model: message.model, cost, stopReason: message.stop_reason, at: Date.now() });

    if (message.stop_reason === 'pause_turn') {
      if (++pauses > MAX_PAUSES) break;
      continue;
    }
    if (message.stop_reason === 'refusal') break;

    const calls = message.content.filter((b) => b.type === 'tool_use');
    if (!calls.length) break;

    // Run the tools Claude asked for, in order.
    const results = [];
    for (const call of calls) {
      if (signal.aborted) {
        results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: 'Stopped by the user before this ran.' });
        continue;
      }
      onEvent({ type: 'tool_start', id: call.id, name: call.name, label: describeTool(call.name, call.input) });
      let result;
      try {
        result = await runOneTool(call);
      } catch (e) {
        if (e instanceof TaskStopped) {
          result = { is_error: true, content: 'Stopped by the user.' };
        } else result = { is_error: true, content: `Error: ${e.message}` };
      }
      const block = { type: 'tool_result', tool_use_id: call.id, content: result.content };
      if (result.is_error) block.is_error = true;
      results.push(block);
      onEvent({ type: 'tool_done', id: call.id, isError: !!result.is_error });
    }
    push({ role: 'user', kind: 'tool_results', content: results, at: Date.now() });

    if (signal.aborted) throw new TaskStopped();
    if (taskLimit > 0 && taskCost >= taskLimit) {
      onEvent({ type: 'notice', text: `Paused: this task reached its $${taskLimit.toFixed(2)} spending limit. Send "continue" to keep going.` });
      return { cost: taskCost, limited: true };
    }
  }
  return { cost: taskCost, stopReason: lastStop };

  // ----- one tool call -----
  async function runOneTool(call) {
    const name = call.name;
    const input = call.input;
    if (lastStop === 'max_tokens') {
      return { is_error: true, content: 'Your request to this tool was cut off because the reply got too long. Split the work into smaller pieces.' };
    }
    const def = toolByName.get(name);
    if (!def) return { is_error: true, content: `There is no tool called ${name}.` };
    const problem = validateInput(def.input_schema, input);
    if (problem) return { is_error: true, content: `The tool input was not valid: ${problem} Raw input: ${JSON.stringify(input).slice(0, 2000)}` };

    // Ask the person first, if this kind of step needs it.
    const fromMcp = mcpMap.get(name);
    const kind = fromMcp ? 'addon' : kindOf(name);
    const needsOk =
      !allowAll &&
      ((kind === 'edit' && !allowEdits) || kind === 'command' || (kind === 'addon' && !fromMcp.autoApprove));
    if (needsOk) {
      const decision = await requestApproval({ id: call.id, name, kind, label: describeTool(name, input), input, server: fromMcp && fromMcp.server });
      if (signal.aborted) throw new TaskStopped();
      if (decision === 'allow_all') allowAll = true;
      else if (decision !== 'allow') {
        return { is_error: true, content: 'The person declined this step. Do not try it again in another way; ask them what they would like instead.' };
      }
    }

    if (fromMcp) {
      const r = await mcp.call(fromMcp.server, fromMcp.tool, input, signal);
      return { content: r.content, is_error: r.isError };
    }
    if (FILE_TOOLS.some((t) => t.name === name)) {
      const r = await runFileTool(folder, name, input, signal);
      return typeof r === 'string' ? { content: r } : { is_error: true, content: r.error };
    }
    if (name === 'read_memory') return { content: (await memory.read()) || '(empty)' };
    if (name === 'remember') {
      const note = String(input.note).trim().slice(0, 1000);
      const current = (await memory.read()) || '';
      if (note && !current.includes(note)) await memory.write(`${current.trim()}\n- ${note}`.trim());
      return { content: 'Saved to memory.' };
    }
    if (name === 'update_memory') {
      await memory.write(String(input.content));
      return { content: 'Memory updated.' };
    }
    if (name === 'read_project_memory') return { content: (await readMemory()) || '(empty)' };
    if (name === 'update_project_memory') {
      await writeMemory(String(input.content).slice(0, 20_000));
      return { content: 'Saved.' };
    }
    if (name === 'load_skill') {
      const s = skills.load(input.name);
      if (!s) return { is_error: true, content: `No skill called ${input.name}. Available: ${skillList.map((x) => x.name).join(', ')}` };
      const files = s.files.length ? `\n\nOther files in this skill (read with read_skill_file): ${s.files.join(', ')}` : '';
      return { content: s.body + files };
    }
    if (name === 'read_skill_file') {
      const text = skills.readSkillFile(input.name, input.path);
      return text == null ? { is_error: true, content: 'File not found in that skill.' } : { content: text };
    }
    if (extraTools && extraTools.defs.some((t) => t.name === name)) {
      const r = await extraTools.run(name, input);
      return typeof r === 'string' ? { content: r } : { is_error: true, content: r.error };
    }
    return { is_error: true, content: `Unknown tool ${name}` };
  }
}

// Keep stream events small: no big inputs or search results over IPC.
function summarizeBlock(b) {
  switch (b.type) {
    case 'tool_use':
      return { type: 'tool_use', id: b.id, name: b.name };
    case 'server_tool_use':
      return { type: 'server_tool_use', id: b.id, name: b.name, input: b.input };
    case 'web_search_tool_result':
    case 'web_fetch_tool_result':
      return { type: b.type, tool_use_id: b.tool_use_id };
    default:
      return { type: b.type };
  }
}

module.exports = { runTask, buildSystemPrompt, describeTool, TaskStopped, WEB_TOOLS };
