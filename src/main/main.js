'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, shell, safeStorage, nativeTheme, dialog, Menu, clipboard } = require('electron');
const { Store } = require('./store');
const { MODELS, EFFORTS, findModel } = require('./models');
const claude = require('./claude');
const { runTask, TaskStopped } = require('./agent');
const { Skills } = require('./skills');
const { McpManager } = require('./mcp');
const { importFile, writeBackup } = require('./importer');
const { Updater } = require('./updater');
const fs = require('fs');

// Only for automated testing: point the app at a fake API and a temp folder.
const BASE_URL = process.env.KITE_BASE_URL || undefined;
if (process.env.KITE_DATA_DIR) app.setPath('userData', process.env.KITE_DATA_DIR);

let store;
let skills;
let mcp;
let updater;
let win;
const running = new Map(); // conversationId -> AbortController

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 500,
    title: 'Kite',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1e1d' : '#faf9f5',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', applyTextSize);

  // Links in answers open in the normal web browser, never inside the app.
  win.webContents.on('context-menu', (_e, params) => showContextMenu(params));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) {
      e.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
}

const TEXT_SIZES = { small: 0.9, normal: 1, large: 1.15 };
function applyTextSize() {
  if (win && !win.isDestroyed()) win.webContents.setZoomFactor(TEXT_SIZES[store.getSettings().textSize] || 1);
}

// Right-click menu: Cut, Copy, Paste and spelling suggestions, like any Windows app.
function showContextMenu(params) {
  const f = params.editFlags || {};
  const items = [];
  if (params.isEditable && params.misspelledWord) {
    for (const word of (params.dictionarySuggestions || []).slice(0, 5)) {
      items.push({ label: word, click: () => win.webContents.replaceMisspelling(word) });
    }
    if (items.length) items.push({ type: 'separator' });
  }
  if (params.linkURL && /^https?:/i.test(params.linkURL)) {
    items.push({ label: 'Open link', click: () => shell.openExternal(params.linkURL) });
    items.push({ label: 'Copy link', click: () => clipboard.writeText(params.linkURL) });
    items.push({ type: 'separator' });
  }
  if (params.isEditable) {
    items.push({ label: 'Cut', role: 'cut', enabled: !!f.canCut });
    items.push({ label: 'Copy', role: 'copy', enabled: !!f.canCopy });
    items.push({ label: 'Paste', role: 'paste', enabled: !!f.canPaste });
    items.push({ type: 'separator' });
    items.push({ label: 'Select all', role: 'selectAll' });
  } else if (params.selectionText && params.selectionText.trim()) {
    items.push({ label: 'Copy', role: 'copy' });
  }
  while (items.length && items[items.length - 1].type === 'separator') items.pop();
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- building a user message from text + attachments ----------

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

function userContent(text, attachments) {
  const blocks = [];
  for (const a of attachments || []) {
    if (a.kind === 'image' && IMAGE_TYPES.has(a.mediaType)) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } });
    } else if (a.kind === 'pdf') {
      blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data }, title: a.name });
    } else if (a.kind === 'text') {
      blocks.push({ type: 'text', text: `Attached file "${a.name}":\n\n${a.text}` });
    }
  }
  blocks.push({ type: 'text', text: text || '(see attached)' });
  return blocks;
}

// ---------- running a task in a conversation ----------

const pendingApprovals = new Map(); // `${conversationId}:${toolUseId}` -> resolve

function projectFor(convo) {
  return convo.projectId ? store.getProject(convo.projectId) : null;
}

// The folder a chat works in: its own, or else its project's.
function folderFor(convo, project) {
  return convo.folder || (project && project.folder) || null;
}

// If agent mode or the folder changed since the chat started, tell Claude in
// the new message (the start of the chat stays as it was, so it stays cached).
function changeNote(convo, folder) {
  if (!convo.system || convo.mode !== 'agent') return null;
  const notes = [];
  if (convo.systemMode && convo.systemMode !== 'agent') {
    notes.push('Agent mode is now on: you can use tools (files, web search, skills, add-ons) to get things done. Look before you change things, and summarise what you did at the end.');
    convo.systemMode = 'agent';
  }
  if ((convo.systemFolder || null) !== folder) {
    notes.push(folder ? `The working folder is now ${folder}. File tools and commands work inside it; paths are relative to it.` : 'This chat no longer has a working folder, so file tools are off.');
    convo.systemFolder = folder;
  }
  return notes.length ? { type: 'text', text: `(Note from Kite: ${notes.join(' ')})` } : null;
}

// Slash commands: "/ponytail-review ..." loads that skill for this message.
function skillPrefix(text) {
  const m = /^\/([a-z0-9_-]+)\b\s*/i.exec(text || '');
  if (!m) return null;
  const s = skills.load(m[1].toLowerCase());
  if (!s) return null;
  return { type: 'text', text: `<skill name="${s.name}">\n${s.body.trim()}\n</skill>\nThe user typed /${s.name}: follow this skill for their request below.` };
}

// Send a message in a conversation and let Claude answer (and, in agent
// mode, work) until it is done. Used by the window and by the project chat.
// The key in use and where to send requests. A key from another provider
// has its own address and gets "compatible" requests.
function apiAccess() {
  const k = store.activeKeyInfo();
  if (!k || !k.secret) return null;
  return { apiKey: k.secret, baseURL: k.baseURL || BASE_URL, compat: !!k.baseURL, models: k.models };
}

// Pick the model to use: one Kite knows, or one the key's provider offers.
function resolveModel(requested, access) {
  const settings = store.getSettings();
  const known = findModel(requested);
  if (known) return known.id;
  if (access && access.models && access.models.includes(requested)) return requested;
  if (access && access.models && access.models.includes(settings.model)) return settings.model;
  return (findModel(settings.model) || MODELS[0]).id;
}

// "https://example.com/v1/" -> "https://example.com" (the SDK adds /v1/...).
function cleanBaseURL(url) {
  const u = String(url || '').trim();
  if (!u) return null;
  let parsed;
  try {
    parsed = new URL(u);
  } catch {
    throw new Error('The API address should look like https://api.example.com');
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('The API address should start with https://');
  return u.replace(/\/+$/, '').replace(/\/v1$/i, '');
}

async function runConversation(conversationId, { text, attachments, model, effort, mode }) {
  const access = apiAccess();
  if (!access) return { ok: false, error: 'Add your API key in Settings first.' };
  const apiKey = access.apiKey;
  if (running.has(conversationId)) return { ok: false, error: 'Still working on the last message.' };
  const convo = store.getConversation(conversationId);
  if (!convo) return { ok: false, error: 'That chat no longer exists.' };

  const settings = store.getSettings();
  const modelId = resolveModel(model || settings.model, access);
  const isFirst = convo.messages.filter((m) => m.role === 'user' && m.kind !== 'tool_results').length === 0;
  if (mode) convo.mode = mode;
  if (convo.role === 'coordinator') convo.mode = 'agent';
  const content = userContent(text, attachments);
  const sp = convo.mode === 'agent' ? skillPrefix(text) : null;
  if (sp) content.unshift(sp);
  const project = projectFor(convo);
  const folder = folderFor(convo, project);
  const note = changeNote(convo, folder);
  if (note) content.unshift(note);
  convo.messages.push({ role: 'user', content, attachments: (attachments || []).map((a) => ({ name: a.name, kind: a.kind })), text, at: Date.now() });
  convo.model = modelId;
  convo.updatedAt = Date.now();
  store.saveConversation(convo);
  if (convo.projectId) store.touchProject(convo.projectId);

  const ctl = new AbortController();
  running.set(conversationId, ctl);
  const emit = (ev) => send('chat:event', { conversationId, ...ev });
  emit({ type: 'start', model: modelId });
  const startCount = convo.messages.length;

  // Keep metadata the user may change while the task runs (title, star).
  const save = (c) => {
    const latest = store.getConversation(conversationId);
    if (!latest) throw new TaskStopped();
    c.title = latest.title;
    c.starred = latest.starred;
    store.saveConversation(c);
  };

  try {
    const result = await runTask({
      apiKey,
      baseURL: access.baseURL,
      compat: access.compat,
      convo,
      model: modelId,
      effort,
      mode: convo.mode,
      project,
      skills,
      mcp: convo.mode === 'agent' ? mcp : null,
      extraTools: convo.role === 'coordinator' && project ? coordinatorTools(project) : null,
      permission: settings.permission,
      taskLimit: settings.taskLimit,
      webSearch: settings.webSearch,
      folder: convo.mode === 'agent' ? folder : null,
      customInstructions: settings.customInstructions,
      memory: {
        enabled: settings.memoryEnabled,
        writable: settings.memoryAutoUpdate,
        read: async () => store.getMemory(),
        write: async (t) => {
          store.setMemory(t);
          send('memory:changed', store.getMemory());
        },
      },
      signal: ctl.signal,
      onEvent: emit,
      save,
      addSpend: (cost) => {
        convo.cost = (convo.cost || 0) + cost;
        const st = store.addSpend(cost);
        send('settings:changed', st);
      },
      readMemory: async () => (store.getProject(convo.projectId) || {}).memory || '',
      writeMemory: async (text) => store.updateProject(convo.projectId, { memory: text }),
      requestApproval: (req) =>
        new Promise((resolve) => {
          const key = `${conversationId}:${req.id}`;
          pendingApprovals.set(key, resolve);
          emit({ type: 'approval', request: req });
        }),
    });
    save(convo);
    emit({ type: 'done', settings: store.getSettings(), limited: !!result.limited });
    if (isFirst && convo.role !== 'coordinator') nameConversation(convo.id, access, text, modelId);
    return { ok: true };
  } catch (err) {
    const fresh = store.getConversation(conversationId);
    if (!fresh) return { ok: true }; // deleted while working
    const stopped = ctl.signal.aborted || err instanceof TaskStopped;
    if (convo.messages.length === startCount) {
      // Nothing came back: take the message back out so it can be sent again.
      convo.messages.pop();
      save(convo);
      const error = stopped ? null : claude.friendlyError(err);
      emit({ type: 'error', error, restoreText: text, restoreAttachments: attachments });
      return { ok: false, error };
    }
    save(convo);
    const error = stopped ? null : claude.friendlyError(err);
    emit({ type: 'done', settings: store.getSettings(), stopped, error });
    return { ok: !error, error };
  } finally {
    running.delete(conversationId);
    for (const [key, resolve] of pendingApprovals) {
      if (key.startsWith(`${conversationId}:`)) {
        resolve('deny');
        pendingApprovals.delete(key);
      }
    }
  }
}

// Tools only the project chat has: start and check threads.
function coordinatorTools(project) {
  return {
    defs: [
      {
        name: 'start_thread',
        description:
          'Start a new thread in this project that works on a task by itself in agent mode. Give it a short title and a complete, self-contained task description (it does not see this chat).',
        input_schema: {
          type: 'object',
          properties: { title: { type: 'string' }, task: { type: 'string' } },
          required: ['title', 'task'],
        },
      },
      {
        name: 'list_threads',
        description: "List this project's threads with their state (working, done, stopped) and when they last changed.",
        input_schema: { type: 'object', properties: {}, required: [] },
      },
      {
        name: 'read_thread',
        description: "Read a thread's task and its latest answer.",
        input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
    ],
    run: async (name, input) => {
      if (name === 'start_thread') {
        const settings = store.getSettings();
        const c = store.createConversation({ model: settings.model, projectId: project.id, role: 'thread', mode: 'agent', title: String(input.title).slice(0, 80) });
        send('chats:changed', {});
        runConversation(c.id, { text: input.task, model: settings.model, effort: settings.effort, mode: 'agent' }).then(() => send('chats:changed', {}));
        return `Started thread "${c.title}" (id ${c.id}). It is working now.`;
      }
      if (name === 'list_threads') {
        const threads = store.listConversations().filter((c) => c.projectId === project.id && c.role !== 'coordinator');
        if (!threads.length) return 'No threads yet.';
        return threads
          .map((t) => `- ${t.title} (id ${t.id}): ${running.has(t.id) ? 'working' : 'idle'}, last change ${new Date(t.updatedAt).toLocaleString()}`)
          .join('\n');
      }
      if (name === 'read_thread') {
        const c = store.getConversation(input.id);
        if (!c || c.projectId !== project.id) return { error: 'No such thread in this project.' };
        const firstUser = c.messages.find((m) => m.role === 'user' && m.kind !== 'tool_results');
        const lastAssistant = [...c.messages].reverse().find((m) => m.role === 'assistant');
        const textOf = (m) => (m && Array.isArray(m.content) ? m.content.filter((b) => b.type === 'text').map((b) => b.text).join('') : '');
        return `Title: ${c.title}\nState: ${running.has(c.id) ? 'working' : 'idle'}\nTask: ${(firstUser && firstUser.text) || ''}\n\nLatest answer:\n${textOf(lastAssistant).slice(0, 8000) || '(none yet)'}`;
      }
      return { error: `Unknown tool ${name}` };
    },
  };
}

// ---------- IPC: things the window can ask for ----------

function registerIpc() {
  ipcMain.handle('app:init', () => ({
    settings: store.getSettings(),
    hasKey: store.hasKey(),
    keyHint: store.keyHint(),
    keys: store.listKeys(),
    update: updater.state,
    hasUpdateToken: !!store.getSecret('github-token'),
    models: MODELS.map(({ id, name, blurb }) => ({ id, name, blurb })),
    efforts: EFFORTS,
    conversations: store.listConversations(),
    projects: store.listProjects(),
    skills: skills.list(),
    running: [...running.keys()],
    version: app.getVersion(),
  }));

  ipcMain.handle('settings:update', (_e, patch) => {
    const before = store.getSettings();
    const next = store.updateSettings(patch || {});
    if (before.autoUpdate !== next.autoUpdate) next.autoUpdate ? updater.start() : updater.stop();
    if (before.textSize !== next.textSize) applyTextSize();
    return next;
  });

  // API keys: several can be saved; one is in use.
  const keyState = () => ({ ok: true, keys: store.listKeys(), hasKey: store.hasKey(), keyHint: store.keyHint(), settings: store.getSettings() });
  ipcMain.handle('key:set', async (_e, key, info = {}) => {
    const trimmed = String(key || '').trim();
    if (!trimmed) return { ok: false, error: 'Paste your API key first.' };
    let baseURL;
    try {
      baseURL = cleanBaseURL(info.baseURL);
    } catch (err) {
      return { ok: false, error: err.message };
    }
    let models = [];
    try {
      models = await claude.testKey({ apiKey: trimmed, baseURL: baseURL || BASE_URL });
    } catch (err) {
      let error = claude.friendlyError(err);
      if (baseURL) {
        error += ' Check that the API address is the one your key\'s website gives for Claude (Anthropic) requests.';
      } else if (!trimmed.startsWith('sk-ant-')) {
        error +=
          " This isn't a key from Anthropic (those start with sk-ant-). If you got it from another website that sells Claude access, fill in the API address that website gives you.";
      }
      return { ok: false, error };
    }
    try {
      store.addKey(trimmed, { label: info.label, creditTotal: info.creditTotal, baseURL, models: baseURL ? models : null });
    } catch (err) {
      return { ok: false, error: `The key works, but could not be saved: ${err.message}` };
    }
    return keyState();
  });
  ipcMain.handle('key:clear', () => {
    store.clearKey();
    return keyState();
  });
  ipcMain.handle('keys:use', (_e, id) => {
    store.setActiveKey(id);
    return keyState();
  });
  ipcMain.handle('keys:remove', (_e, id) => {
    store.removeKey(id);
    return keyState();
  });
  ipcMain.handle('keys:update', (_e, id, patch) => {
    store.updateKeyInfo(id, patch || {});
    return keyState();
  });

  // Memory shared by every chat
  ipcMain.handle('memory:get', () => store.getMemory());
  ipcMain.handle('memory:set', (_e, text) => store.setMemory(text));

  // Import from a Claude account export or a Kite backup; back up Kite.
  ipcMain.handle('data:import', async () =>
    wrap(async () => {
      const r = await dialog.showOpenDialog(win, {
        title: 'Choose your Claude export (.zip) or a Kite backup',
        properties: ['openFile'],
        filters: [{ name: 'Claude export or Kite backup', extensions: ['zip', 'json'] }],
      });
      if (r.canceled) return { canceled: true };
      const report = importFile(r.filePaths[0], store);
      send('chats:changed', {});
      send('memory:changed', store.getMemory());
      return { report, conversations: store.listConversations(), projects: store.listProjects() };
    })
  );
  ipcMain.handle('data:backup', async () =>
    wrap(async () => {
      const day = new Date().toISOString().slice(0, 10);
      const r = await dialog.showSaveDialog(win, { title: 'Save a backup of your chats', defaultPath: `Kite backup ${day}.zip`, filters: [{ name: 'Zip', extensions: ['zip'] }] });
      if (r.canceled || !r.filePath) return { canceled: true };
      writeBackup(store, r.filePath, app.getVersion());
      return { file: r.filePath };
    })
  );
  ipcMain.handle('data:openFolder', () => shell.openPath(app.getPath('userData')));

  // Updates
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:install', () => updater.install());
  ipcMain.handle('update:setToken', (_e, token) => {
    store.setSecret('github-token', token);
    return !!store.getSecret('github-token');
  });

  // Chats and threads
  ipcMain.handle('chats:list', () => store.listConversations());
  ipcMain.handle('chats:get', (_e, id) => store.getConversation(id));
  ipcMain.handle('chats:create', (_e, opts = {}) => {
    const settings = store.getSettings();
    // New chats outside a project start in the default folder, if one is set.
    const folder = opts.folder !== undefined ? opts.folder : opts.projectId ? null : settings.defaultFolder;
    return store.createConversation({ model: opts.model || settings.model, projectId: opts.projectId || null, role: opts.projectId ? 'thread' : 'chat', mode: opts.mode || 'chat', folder });
  });
  ipcMain.handle('chats:setFolder', (_e, id, folder) => store.setConversationFolder(id, folder || null));
  ipcMain.handle('chats:setMode', (_e, id, mode) => {
    const c = store.getConversation(id);
    if (!c || running.has(id)) return c;
    c.mode = mode === 'agent' ? 'agent' : 'chat';
    return store.saveConversation(c);
  });
  ipcMain.handle('chats:rename', (_e, id, title) => store.renameConversation(id, title));
  ipcMain.handle('chats:star', (_e, id, starred) => store.starConversation(id, starred));
  ipcMain.handle('chats:delete', (_e, id) => {
    const ctl = running.get(id);
    if (ctl) ctl.abort();
    store.deleteConversation(id);
    return true;
  });

  ipcMain.handle('chat:stop', (_e, id) => {
    const ctl = running.get(id);
    if (ctl) ctl.abort();
    for (const [key, resolve] of pendingApprovals) {
      if (key.startsWith(`${id}:`)) {
        resolve('deny');
        pendingApprovals.delete(key);
      }
    }
    return !!ctl;
  });
  ipcMain.handle('chat:approve', (_e, conversationId, toolUseId, decision) => {
    const key = `${conversationId}:${toolUseId}`;
    const resolve = pendingApprovals.get(key);
    if (resolve) {
      pendingApprovals.delete(key);
      resolve(decision);
    }
    return !!resolve;
  });
  ipcMain.handle('chat:send', (_e, payload) => runConversation(payload.conversationId, payload));

  // Projects
  ipcMain.handle('projects:list', () => store.listProjects());
  ipcMain.handle('projects:get', (_e, id) => store.getProject(id));
  ipcMain.handle('projects:create', (_e, data) => store.createProject(data || {}));
  ipcMain.handle('projects:update', (_e, id, patch) => store.updateProject(id, patch || {}));
  ipcMain.handle('projects:delete', (_e, id) => {
    for (const c of store.listConversations()) if (c.projectId === id && running.has(c.id)) running.get(c.id).abort();
    store.deleteProject(id);
    return true;
  });
  ipcMain.handle('projects:coordinator', (_e, projectId) => {
    const existing = store.listConversations().find((c) => c.projectId === projectId && c.role === 'coordinator');
    if (existing) return store.getConversation(existing.id);
    return store.createConversation({ model: store.getSettings().model, projectId, role: 'coordinator', mode: 'agent', title: 'Project chat' });
  });
  ipcMain.handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('shell:openPath', (_e, p) => (p ? shell.openPath(p) : null));
  // Project files: text documents every chat in the project reads.
  ipcMain.handle('projects:addFiles', async (_e, id) =>
    wrap(async () => {
      const p = store.getProject(id);
      if (!p) throw new Error('That project no longer exists.');
      const r = await dialog.showOpenDialog(win, { title: 'Add files to the project', properties: ['openFile', 'multiSelections'] });
      if (r.canceled) return { project: p };
      const knowledge = [...(p.knowledge || [])];
      const skipped = [];
      for (const f of r.filePaths) {
        const buf = fs.readFileSync(f);
        if (buf.length > 2_000_000 || buf.subarray(0, 8000).includes(0)) {
          skipped.push(path.basename(f));
          continue;
        }
        knowledge.push({ name: path.basename(f), text: buf.toString('utf8') });
      }
      return { project: store.updateProject(id, { knowledge }), skipped };
    })
  );

  // Skills
  ipcMain.handle('skills:list', () => skills.list());
  ipcMain.handle('skills:set', (_e, name, opts) => skills.setOptions(name, opts || {}));
  ipcMain.handle('skills:remove', (_e, name) => skills.remove(name));
  ipcMain.handle('skills:installGitHub', async (_e, url) => wrap(async () => ({ added: await skills.installFromGitHub(url), list: skills.list() })));
  ipcMain.handle('skills:installFolder', async () =>
    wrap(async () => {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Choose a skill folder (it contains SKILL.md)' });
      if (r.canceled) return { added: [], list: skills.list() };
      return { added: await skills.installFromFolder(r.filePaths[0]), list: skills.list() };
    })
  );
  ipcMain.handle('skills:installZip', async () =>
    wrap(async () => {
      const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Skill (.zip or .skill)', extensions: ['zip', 'skill'] }] });
      if (r.canceled) return { added: [], list: skills.list() };
      return { added: await skills.installFromZip(r.filePaths[0]), list: skills.list() };
    })
  );
  ipcMain.handle('skills:importClaudeCode', async () => wrap(async () => ({ added: await skills.importFromClaudeCode(), list: skills.list() })));
  ipcMain.handle('skills:openFolder', () => shell.openPath(skills.dir));

  // Add-ons (MCP servers)
  ipcMain.handle('mcp:list', () => mcp.list());
  ipcMain.handle('mcp:upsert', (_e, server) => wrap(async () => ({ list: mcp.upsert(server) })));
  ipcMain.handle('mcp:set', (_e, name, opts) => mcp.setOptions(name, opts || {}));
  ipcMain.handle('mcp:remove', (_e, name) => mcp.remove(name));
  ipcMain.handle('mcp:import', () => wrap(async () => mcp.importFromClaudeDesktop()));
  ipcMain.handle('mcp:importText', (_e, text, name) => wrap(async () => mcp.importFromText(text, name)));
  ipcMain.handle('mcp:test', (_e, name) =>
    wrap(async () => {
      mcp.disconnect(name);
      const c = await mcp.connect(name);
      return { tools: c.tools.map((t) => t.name), list: mcp.list() };
    })
  );
}

async function wrap(fn) {
  try {
    return { ok: true, ...(await fn()) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function nameConversation(id, access, firstMessage, modelId) {
  try {
    const current = store.getConversation(id);
    if (!current || current.title !== 'New chat') return;
    const { title, cost } = await claude.makeTitle({
      apiKey: access.apiKey,
      baseURL: access.baseURL,
      firstMessage: firstMessage || 'Attached files',
      model: access.compat ? modelId : undefined,
    });
    const settings = store.addSpend(cost);
    if (title) {
      store.renameConversation(id, title);
      send('chats:renamed', { id, title, settings });
    }
  } catch {
    /* a title is nice to have; ignore failures */
  }
}

// One copy of the app at a time, so two windows never write the same files.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.kite.chat');
    store = new Store(app.getPath('userData'), safeStorage);
    skills = new Skills(path.join(app.getPath('userData'), 'skills'));
    mcp = new McpManager(path.join(app.getPath('userData'), 'addons.json'));
    updater = new Updater({ app, send, getToken: () => store.getSecret('github-token') });
    registerIpc();
    createWindow();
    if (store.getSettings().autoUpdate) updater.start();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => mcp && mcp.closeAll());

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
