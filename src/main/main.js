'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, shell, safeStorage, nativeTheme, dialog } = require('electron');
const { Store } = require('./store');
const { MODELS, EFFORTS, findModel } = require('./models');
const claude = require('./claude');
const { runTask, TaskStopped } = require('./agent');
const { Skills } = require('./skills');
const { McpManager } = require('./mcp');

// Only for automated testing: point the app at a fake API and a temp folder.
const BASE_URL = process.env.KITE_BASE_URL || undefined;
if (process.env.KITE_DATA_DIR) app.setPath('userData', process.env.KITE_DATA_DIR);

let store;
let skills;
let mcp;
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

  // Links in answers open in the normal web browser, never inside the app.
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
async function runConversation(conversationId, { text, attachments, model, effort, mode }) {
  const apiKey = store.getKey();
  if (!apiKey) return { ok: false, error: 'Add your API key in Settings first.' };
  if (running.has(conversationId)) return { ok: false, error: 'Still working on the last message.' };
  const convo = store.getConversation(conversationId);
  if (!convo) return { ok: false, error: 'That chat no longer exists.' };

  const settings = store.getSettings();
  const modelId = (findModel(model) || findModel(settings.model)).id;
  const isFirst = convo.messages.filter((m) => m.role === 'user' && m.kind !== 'tool_results').length === 0;
  if (mode) convo.mode = mode;
  if (convo.role === 'coordinator') convo.mode = 'agent';
  const content = userContent(text, attachments);
  const sp = convo.mode === 'agent' ? skillPrefix(text) : null;
  if (sp) content.unshift(sp);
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
    const project = projectFor(convo);
    const result = await runTask({
      apiKey,
      baseURL: BASE_URL,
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
    if (isFirst && convo.role !== 'coordinator') nameConversation(convo.id, apiKey, text);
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
    models: MODELS.map(({ id, name, blurb }) => ({ id, name, blurb })),
    efforts: EFFORTS,
    conversations: store.listConversations(),
    projects: store.listProjects(),
    skills: skills.list(),
    running: [...running.keys()],
    version: app.getVersion(),
  }));

  ipcMain.handle('settings:update', (_e, patch) => store.updateSettings(patch || {}));

  ipcMain.handle('key:set', async (_e, key) => {
    const trimmed = String(key || '').trim();
    if (!trimmed) return { ok: false, error: 'Paste your API key first.' };
    try {
      await claude.testKey({ apiKey: trimmed, baseURL: BASE_URL });
    } catch (err) {
      return { ok: false, error: claude.friendlyError(err) };
    }
    try {
      store.setKey(trimmed);
    } catch (err) {
      return { ok: false, error: `The key works, but could not be saved: ${err.message}` };
    }
    return { ok: true, keyHint: store.keyHint() };
  });

  ipcMain.handle('key:clear', () => {
    store.clearKey();
    return { ok: true };
  });

  // Chats and threads
  ipcMain.handle('chats:list', () => store.listConversations());
  ipcMain.handle('chats:get', (_e, id) => store.getConversation(id));
  ipcMain.handle('chats:create', (_e, opts = {}) =>
    store.createConversation({ model: opts.model || store.getSettings().model, projectId: opts.projectId || null, role: opts.projectId ? 'thread' : 'chat', mode: opts.mode || 'chat' })
  );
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

async function nameConversation(id, apiKey, firstMessage) {
  try {
    const current = store.getConversation(id);
    if (!current || current.title !== 'New chat') return;
    const { title, cost } = await claude.makeTitle({ apiKey, baseURL: BASE_URL, firstMessage: firstMessage || 'Attached files' });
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
    registerIpc();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => mcp && mcp.closeAll());

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
