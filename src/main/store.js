'use strict';

// Everything is stored locally, in the app's own data folder on this computer
// (on Windows: %APPDATA%\Kite). Nothing is shared between people: each copy
// of the app has its own settings, key and chats.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_SETTINGS = {
  theme: 'system', // 'light' | 'dark' | 'system'
  model: 'claude-opus-5-5',
  effort: 'medium',
  creditTotal: 100, // dollars of credit on the key
  spent: 0, // dollars spent so far, as counted by this app
  name: '',
  permission: 'ask', // agent mode: 'ask' | 'edits' | 'all'
  taskLimit: 2, // agent mode: dollars per task before pausing (0 = no limit)
  webSearch: true, // agent mode: allow web search and web page reading
};

class Store {
  // `crypt` is an object with isEncryptionAvailable/encryptString/decryptString
  // (Electron's safeStorage in the app, a stand-in in tests).
  constructor(dir, crypt) {
    this.dir = dir;
    this.crypt = crypt;
    this.chatDir = path.join(dir, 'conversations');
    fs.mkdirSync(this.chatDir, { recursive: true });
    this.projectDir = path.join(dir, 'projects');
    fs.mkdirSync(this.projectDir, { recursive: true });
    this.settingsFile = path.join(dir, 'settings.json');
    this.keyFile = path.join(dir, 'key.bin');
  }

  // ---------- small helpers ----------

  _readJSON(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  // Write to a temp file, then rename, so a crash never leaves half a file.
  _writeJSON(file, data) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }

  // ---------- settings ----------

  getSettings() {
    return { ...DEFAULT_SETTINGS, ...this._readJSON(this.settingsFile, {}) };
  }

  updateSettings(patch) {
    const allowed = Object.keys(DEFAULT_SETTINGS);
    const clean = {};
    for (const k of allowed) if (k in patch) clean[k] = patch[k];
    if ('creditTotal' in clean) clean.creditTotal = Math.max(0, Number(clean.creditTotal) || 0);
    if ('spent' in clean) clean.spent = Math.max(0, Number(clean.spent) || 0);
    if ('taskLimit' in clean) clean.taskLimit = Math.max(0, Number(clean.taskLimit) || 0);
    if ('permission' in clean && !['ask', 'edits', 'all'].includes(clean.permission)) delete clean.permission;
    const next = { ...this.getSettings(), ...clean };
    this._writeJSON(this.settingsFile, next);
    return next;
  }

  addSpend(dollars) {
    if (!(dollars > 0)) return this.getSettings();
    const s = this.getSettings();
    return this.updateSettings({ spent: s.spent + dollars });
  }

  // ---------- API key ----------
  // The key is encrypted with the operating system's own protection (on
  // Windows that is DPAPI, tied to your Windows account) before it is saved.

  hasKey() {
    return fs.existsSync(this.keyFile);
  }

  getKey() {
    if (!this.hasKey()) return null;
    try {
      const buf = fs.readFileSync(this.keyFile);
      if (buf.subarray(0, 4).toString() === 'PLN:') return buf.subarray(4).toString('utf8');
      return this.crypt.decryptString(buf);
    } catch {
      return null;
    }
  }

  setKey(key) {
    const trimmed = String(key || '').trim();
    if (!trimmed) {
      this.clearKey();
      return;
    }
    let buf;
    if (this.crypt.isEncryptionAvailable()) {
      buf = this.crypt.encryptString(trimmed);
    } else {
      // Very rare (some Linux setups). Still stored only on this computer.
      buf = Buffer.concat([Buffer.from('PLN:'), Buffer.from(trimmed, 'utf8')]);
    }
    fs.writeFileSync(this.keyFile, buf, { mode: 0o600 });
  }

  clearKey() {
    try {
      fs.unlinkSync(this.keyFile);
    } catch {
      /* already gone */
    }
  }

  // A short, safe-to-show hint like "sk-ant-…4f2a".
  keyHint() {
    const k = this.getKey();
    if (!k) return null;
    return `${k.slice(0, 7)}…${k.slice(-4)}`;
  }

  // ---------- conversations ----------

  _chatFile(id) {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Bad conversation id');
    return path.join(this.chatDir, `${id}.json`);
  }

  listConversations() {
    const items = [];
    for (const f of fs.readdirSync(this.chatDir)) {
      if (!f.endsWith('.json')) continue;
      const c = this._readJSON(path.join(this.chatDir, f), null);
      if (!c) continue;
      items.push({ id: c.id, title: c.title, updatedAt: c.updatedAt, starred: !!c.starred, projectId: c.projectId || null, role: c.role || 'chat', mode: c.mode || 'chat' });
    }
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return items;
  }

  createConversation({ model, projectId = null, role = 'chat', mode = 'chat', title = 'New chat' }) {
    const now = Date.now();
    const c = { id: crypto.randomUUID(), title, createdAt: now, updatedAt: now, model, messages: [], cost: 0, projectId, role, mode };
    this.saveConversation(c);
    return c;
  }

  getConversation(id) {
    return this._readJSON(this._chatFile(id), null);
  }

  saveConversation(c) {
    this._writeJSON(this._chatFile(c.id), c);
    return c;
  }

  renameConversation(id, title) {
    const c = this.getConversation(id);
    if (!c) return null;
    c.title = String(title || '').trim().slice(0, 120) || c.title;
    return this.saveConversation(c);
  }

  starConversation(id, starred) {
    const c = this.getConversation(id);
    if (!c) return null;
    c.starred = !!starred;
    return this.saveConversation(c);
  }

  // ---------- projects ----------
  // A project groups threads that share instructions, a folder and a memory.

  _projectFile(id) {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Bad project id');
    return path.join(this.projectDir, `${id}.json`);
  }

  listProjects() {
    const out = [];
    for (const f of fs.readdirSync(this.projectDir)) {
      if (!f.endsWith('.json')) continue;
      const p = this._readJSON(path.join(this.projectDir, f), null);
      if (p) out.push({ id: p.id, name: p.name, updatedAt: p.updatedAt, folder: p.folder || null });
    }
    out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out;
  }

  getProject(id) {
    if (!id) return null;
    return this._readJSON(this._projectFile(id), null);
  }

  createProject({ name, instructions = '', folder = null }) {
    const now = Date.now();
    const p = { id: crypto.randomUUID(), name: String(name || 'New project').trim().slice(0, 80) || 'New project', instructions, folder, memory: '', createdAt: now, updatedAt: now };
    this._writeJSON(this._projectFile(p.id), p);
    return p;
  }

  updateProject(id, patch) {
    const p = this.getProject(id);
    if (!p) return null;
    for (const k of ['name', 'instructions', 'folder', 'memory']) if (k in patch) p[k] = patch[k];
    if (typeof p.name === 'string') p.name = p.name.trim().slice(0, 80) || 'Project';
    p.updatedAt = Date.now();
    this._writeJSON(this._projectFile(id), p);
    return p;
  }

  touchProject(id) {
    const p = this.getProject(id);
    if (p) this.updateProject(id, {});
  }

  // Deletes the project and its threads (never the files in its folder).
  deleteProject(id) {
    for (const c of this.listConversations()) if (c.projectId === id) this.deleteConversation(c.id);
    try {
      fs.unlinkSync(this._projectFile(id));
    } catch {
      /* already gone */
    }
  }

  deleteConversation(id) {
    try {
      fs.unlinkSync(this._chatFile(id));
    } catch {
      /* already gone */
    }
  }
}

module.exports = { Store, DEFAULT_SETTINGS };
