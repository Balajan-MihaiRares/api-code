'use strict';

const path = require('path');
const { app, BrowserWindow, ipcMain, shell, safeStorage, nativeTheme } = require('electron');
const { Store } = require('./store');
const { MODELS, EFFORTS, findModel } = require('./models');
const claude = require('./claude');

// Only for automated testing: point the app at a fake API and a temp folder.
const BASE_URL = process.env.KITE_BASE_URL || undefined;
if (process.env.KITE_DATA_DIR) app.setPath('userData', process.env.KITE_DATA_DIR);

let store;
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

// ---------- IPC: things the window can ask for ----------

function registerIpc() {
  ipcMain.handle('app:init', () => ({
    settings: store.getSettings(),
    hasKey: store.hasKey(),
    keyHint: store.keyHint(),
    models: MODELS.map(({ id, name, blurb }) => ({ id, name, blurb })),
    efforts: EFFORTS,
    conversations: store.listConversations(),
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
    store.setKey(trimmed);
    return { ok: true, keyHint: store.keyHint() };
  });

  ipcMain.handle('key:clear', () => {
    store.clearKey();
    return { ok: true };
  });

  ipcMain.handle('chats:list', () => store.listConversations());
  ipcMain.handle('chats:get', (_e, id) => store.getConversation(id));
  ipcMain.handle('chats:create', (_e, { model } = {}) => store.createConversation({ model: model || store.getSettings().model }));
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
    return !!ctl;
  });

  // Send a message and stream the answer back with 'chat:event' messages.
  ipcMain.handle('chat:send', async (_e, { conversationId, text, attachments, model, effort }) => {
    const apiKey = store.getKey();
    if (!apiKey) return { ok: false, error: 'Add your API key in Settings first.' };
    if (running.has(conversationId)) return { ok: false, error: 'Still answering the last message.' };

    const convo = store.getConversation(conversationId);
    if (!convo) return { ok: false, error: 'That chat no longer exists.' };

    const modelId = (findModel(model) || findModel(store.getSettings().model)).id;
    const isFirst = convo.messages.length === 0;
    convo.messages.push({
      role: 'user',
      content: userContent(text, attachments),
      attachments: (attachments || []).map((a) => ({ name: a.name, kind: a.kind })),
      text,
      at: Date.now(),
    });
    convo.model = modelId;
    convo.updatedAt = Date.now();
    store.saveConversation(convo);

    const ctl = new AbortController();
    running.set(conversationId, ctl);
    let partialText = '';
    send('chat:event', { conversationId, type: 'start', model: modelId });

    try {
      const result = await claude.streamReply({
        apiKey,
        baseURL: BASE_URL,
        model: modelId,
        effort,
        storedMessages: convo.messages,
        signal: ctl.signal,
        onEvent: (ev) => {
          if (ev.type === 'text') partialText += ev.text;
          send('chat:event', { conversationId, ...ev });
        },
      });

      // The chat may have been renamed, starred or deleted while answering.
      const latest = store.getConversation(conversationId);
      if (!latest) return { ok: true };
      convo.title = latest.title;
      convo.starred = latest.starred;
      convo.messages.push({
        role: 'assistant',
        content: result.content,
        model: result.model,
        cost: result.cost,
        stopReason: result.stopReason,
        at: Date.now(),
      });
      convo.cost = (convo.cost || 0) + result.cost;
      convo.updatedAt = Date.now();
      store.saveConversation(convo);
      const settings = store.addSpend(result.cost);
      send('chat:event', { conversationId, type: 'done', message: convo.messages[convo.messages.length - 1], settings });

      if (isFirst) nameConversation(convo.id, apiKey, text);
      return { ok: true };
    } catch (err) {
      const aborted = ctl.signal.aborted;
      const fresh = store.getConversation(conversationId);
      if (!fresh) return { ok: true }; // deleted while answering
      if (aborted && partialText) {
        // Keep what was written so far. Usage is unknown for a stopped answer,
        // so the spend counter can't count it exactly.
        fresh.messages.push({ role: 'assistant', content: [{ type: 'text', text: partialText }], model: modelId, stopped: true, at: Date.now() });
        fresh.updatedAt = Date.now();
        store.saveConversation(fresh);
        send('chat:event', { conversationId, type: 'done', message: fresh.messages[fresh.messages.length - 1], settings: store.getSettings() });
        return { ok: true };
      }
      // Nothing came back: take the message back out so it can be sent again.
      const last = fresh.messages[fresh.messages.length - 1];
      if (last && last.role === 'user') fresh.messages.pop();
      store.saveConversation(fresh);
      const error = aborted ? null : claude.friendlyError(err);
      send('chat:event', { conversationId, type: 'error', error, restoreText: text, restoreAttachments: attachments });
      return { ok: false, error };
    } finally {
      running.delete(conversationId);
    }
  });
}

async function nameConversation(id, apiKey, firstMessage) {
  try {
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
    registerIpc();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
