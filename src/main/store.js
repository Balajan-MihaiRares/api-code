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
  // Memory and instructions shared by every chat (kept on this computer,
  // so they stay the same whichever API key is in use).
  memoryEnabled: true, // Claude sees the memory in every chat
  memoryAutoUpdate: true, // Claude may add to the memory by itself
  customInstructions: '', // "what Claude should know about you and how to answer"
  defaultFolder: null, // folder new chats work in (agent mode), or null
  textSize: 'normal', // 'small' | 'normal' | 'large'
  enterToSend: true, // Enter sends (Shift+Enter = new line); false: Ctrl+Enter sends
  autoUpdate: true, // download new versions of Kite by itself
  activeKey: null, // id of the API key in use
};

const MAX_MEMORY = 40_000; // characters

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
    this.keyFile = path.join(dir, 'key.bin'); // only in versions before 0.3
    this.keysDir = path.join(dir, 'keys');
    fs.mkdirSync(this.keysDir, { recursive: true });
    this.keysFile = path.join(dir, 'keys.json');
    this.memoryFile = path.join(dir, 'memory.md');
    this._migrateOldKey();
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

  _rawSettings() {
    return { ...DEFAULT_SETTINGS, ...this._readJSON(this.settingsFile, {}) };
  }

  // The credit and spend shown belong to the key in use.
  getSettings() {
    const s = this._rawSettings();
    const k = this._activeEntry(s);
    if (k) {
      s.creditTotal = k.creditTotal;
      s.spent = k.spent;
    }
    return s;
  }

  updateSettings(patch) {
    const allowed = Object.keys(DEFAULT_SETTINGS);
    const clean = {};
    for (const k of allowed) if (k in patch) clean[k] = patch[k];
    delete clean.activeKey; // changed only with setActiveKey
    if ('creditTotal' in clean) clean.creditTotal = Math.max(0, Number(clean.creditTotal) || 0);
    if ('spent' in clean) clean.spent = Math.max(0, Number(clean.spent) || 0);
    if ('taskLimit' in clean) clean.taskLimit = Math.max(0, Number(clean.taskLimit) || 0);
    if ('permission' in clean && !['ask', 'edits', 'all'].includes(clean.permission)) delete clean.permission;
    if ('textSize' in clean && !['small', 'normal', 'large'].includes(clean.textSize)) delete clean.textSize;
    if ('customInstructions' in clean) clean.customInstructions = String(clean.customInstructions || '').slice(0, 8000);
    if ('defaultFolder' in clean) clean.defaultFolder = clean.defaultFolder ? String(clean.defaultFolder) : null;
    for (const b of ['memoryEnabled', 'memoryAutoUpdate', 'enterToSend', 'autoUpdate', 'webSearch']) if (b in clean) clean[b] = !!clean[b];

    const raw = this._rawSettings();
    const active = this._activeEntry(raw);
    if (active && ('creditTotal' in clean || 'spent' in clean)) {
      this.updateKeyInfo(active.id, { creditTotal: clean.creditTotal, spent: clean.spent });
      delete clean.creditTotal;
      delete clean.spent;
    }
    this._writeJSON(this.settingsFile, { ...raw, ...clean });
    return this.getSettings();
  }

  addSpend(dollars) {
    if (!(dollars > 0)) return this.getSettings();
    const s = this.getSettings();
    return this.updateSettings({ spent: s.spent + dollars });
  }

  // ---------- memory shared by every chat ----------

  getMemory() {
    try {
      return fs.readFileSync(this.memoryFile, 'utf8');
    } catch {
      return '';
    }
  }

  setMemory(text) {
    const t = String(text || '').slice(0, MAX_MEMORY);
    const tmp = `${this.memoryFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, t);
    fs.renameSync(tmp, this.memoryFile);
    return t;
  }

  // ---------- API keys ----------
  // You can save more than one key (for example yours and a friend's) and
  // switch between them. Each key is encrypted with the operating system's
  // own protection (on Windows that is DPAPI, tied to your Windows account)
  // and keeps its own credit and spend. Chats, projects and memory do not
  // belong to a key, so switching keys keeps everything.

  _keyEntries() {
    const list = this._readJSON(this.keysFile, []);
    return Array.isArray(list) ? list : [];
  }

  _saveKeyEntries(list) {
    this._writeJSON(this.keysFile, list);
  }

  _activeEntry(settings = this._rawSettings()) {
    const list = this._keyEntries();
    return list.find((k) => k.id === settings.activeKey) || list[0] || null;
  }

  _keyPath(id) {
    if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Bad key id');
    return path.join(this.keysDir, `${id}.bin`);
  }

  _encrypt(text) {
    if (this.crypt.isEncryptionAvailable()) return this.crypt.encryptString(text);
    // Very rare (some Linux setups). Still stored only on this computer.
    return Buffer.concat([Buffer.from('PLN:'), Buffer.from(text, 'utf8')]);
  }

  _decrypt(buf) {
    if (buf.subarray(0, 4).toString() === 'PLN:') return buf.subarray(4).toString('utf8');
    return this.crypt.decryptString(buf);
  }

  // Versions before 0.3 kept one key in key.bin and its spend in settings.
  _migrateOldKey() {
    if (!fs.existsSync(this.keyFile) || fs.existsSync(this.keysFile)) return;
    try {
      const raw = this._readJSON(this.settingsFile, {});
      const id = crypto.randomUUID();
      const secret = this._decrypt(fs.readFileSync(this.keyFile));
      fs.copyFileSync(this.keyFile, this._keyPath(id));
      this._saveKeyEntries([
        { id, label: 'My key', hint: hintOf(secret), creditTotal: raw.creditTotal ?? 100, spent: raw.spent ?? 0, addedAt: Date.now() },
      ]);
      this._writeJSON(this.settingsFile, { ...raw, activeKey: id });
      fs.unlinkSync(this.keyFile);
    } catch {
      /* leave the old file; the person can add the key again */
    }
  }

  listKeys() {
    const active = this._activeEntry();
    return this._keyEntries().map((k) => ({ ...k, active: !!active && k.id === active.id }));
  }

  addKey(key, { label, creditTotal = 100, spent = 0, baseURL = null, models = null } = {}) {
    const trimmed = String(key || '').trim();
    if (!trimmed) throw new Error('Paste your API key first.');
    const list = this._keyEntries();
    const existing = list.find((k) => k.hint === hintOf(trimmed) && this._secretOf(k.id) === trimmed);
    if (existing) {
      this.updateKeyInfo(existing.id, { baseURL, models });
      this.setActiveKey(existing.id);
      return existing;
    }
    const id = crypto.randomUUID();
    fs.writeFileSync(this._keyPath(id), this._encrypt(trimmed), { mode: 0o600 });
    const entry = {
      id,
      label: String(label || '').trim().slice(0, 40) || (list.length ? `Key ${list.length + 1}` : 'My key'),
      hint: hintOf(trimmed),
      creditTotal: Math.max(0, Number(creditTotal) || 0),
      spent: Math.max(0, Number(spent) || 0),
      addedAt: Date.now(),
    };
    // A key from another provider has its own API address, and the models it offers.
    if (baseURL) entry.baseURL = String(baseURL);
    if (Array.isArray(models) && models.length) entry.models = models.map(String).slice(0, 200);
    list.push(entry);
    this._saveKeyEntries(list);
    this.setActiveKey(id);
    return entry;
  }

  updateKeyInfo(id, patch) {
    const list = this._keyEntries();
    const k = list.find((x) => x.id === id);
    if (!k) return null;
    if (patch.label !== undefined) k.label = String(patch.label || '').trim().slice(0, 40) || k.label;
    if (patch.creditTotal !== undefined) k.creditTotal = Math.max(0, Number(patch.creditTotal) || 0);
    if (patch.spent !== undefined) k.spent = Math.max(0, Number(patch.spent) || 0);
    if (patch.baseURL !== undefined) {
      if (patch.baseURL) k.baseURL = String(patch.baseURL);
      else delete k.baseURL;
    }
    if (patch.models !== undefined) {
      if (Array.isArray(patch.models) && patch.models.length) k.models = patch.models.map(String).slice(0, 200);
      else delete k.models;
    }
    this._saveKeyEntries(list);
    return k;
  }

  setActiveKey(id) {
    if (!this._keyEntries().some((k) => k.id === id)) return false;
    const raw = this._readJSON(this.settingsFile, {});
    this._writeJSON(this.settingsFile, { ...raw, activeKey: id });
    return true;
  }

  removeKey(id) {
    const list = this._keyEntries().filter((k) => k.id !== id);
    this._saveKeyEntries(list);
    try {
      fs.unlinkSync(this._keyPath(id));
    } catch {
      /* already gone */
    }
    const raw = this._readJSON(this.settingsFile, {});
    if (raw.activeKey === id) this._writeJSON(this.settingsFile, { ...raw, activeKey: list[0] ? list[0].id : null });
  }

  _secretOf(id) {
    try {
      return this._decrypt(fs.readFileSync(this._keyPath(id)));
    } catch {
      return null;
    }
  }

  hasKey() {
    return !!this._activeEntry();
  }

  getKey() {
    const k = this._activeEntry();
    return k ? this._secretOf(k.id) : null;
  }

  // The key in use with its API address (null = Anthropic's) and models.
  activeKeyInfo() {
    const k = this._activeEntry();
    if (!k) return null;
    return { id: k.id, secret: this._secretOf(k.id), baseURL: k.baseURL || null, models: k.models || null };
  }

  // Older name kept for callers: adds the key and makes it the one in use.
  setKey(key, info) {
    if (!String(key || '').trim()) return this.clearKey();
    return this.addKey(key, info);
  }

  clearKey() {
    const k = this._activeEntry();
    if (k) this.removeKey(k.id);
  }

  // A short, safe-to-show hint like "sk-ant-…4f2a".
  keyHint() {
    const k = this._activeEntry();
    return k ? k.hint : null;
  }

  // Other secrets (such as a GitHub token for updates), encrypted the same way.
  getSecret(name) {
    try {
      return this._decrypt(fs.readFileSync(path.join(this.dir, `${safeSecret(name)}.secret`)));
    } catch {
      return null;
    }
  }

  setSecret(name, value) {
    const file = path.join(this.dir, `${safeSecret(name)}.secret`);
    const v = String(value || '').trim();
    if (!v) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* already gone */
      }
      return;
    }
    fs.writeFileSync(file, this._encrypt(v), { mode: 0o600 });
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
      items.push({ id: c.id, title: c.title, updatedAt: c.updatedAt, starred: !!c.starred, projectId: c.projectId || null, role: c.role || 'chat', mode: c.mode || 'chat', sourceId: c.sourceId || null });
    }
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return items;
  }

  createConversation({ model, projectId = null, role = 'chat', mode = 'chat', title = 'New chat', folder = null }) {
    const now = Date.now();
    const c = { id: crypto.randomUUID(), title, createdAt: now, updatedAt: now, model, messages: [], cost: 0, projectId, role, mode, folder: folder || null };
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

  // The folder a chat works in. For a project thread, null means "use the
  // project's folder".
  setConversationFolder(id, folder) {
    const c = this.getConversation(id);
    if (!c) return null;
    c.folder = folder ? String(folder) : null;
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
      if (p) out.push({ id: p.id, name: p.name, updatedAt: p.updatedAt, folder: p.folder || null, sourceId: p.sourceId || null });
    }
    out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out;
  }

  getProject(id) {
    if (!id) return null;
    return this._readJSON(this._projectFile(id), null);
  }

  createProject({ name, instructions = '', folder = null, memory = '', knowledge = [], sourceId = null }) {
    const now = Date.now();
    const p = { id: crypto.randomUUID(), name: String(name || 'New project').trim().slice(0, 80) || 'New project', instructions, folder, memory, knowledge: cleanKnowledge(knowledge), createdAt: now, updatedAt: now };
    if (sourceId) p.sourceId = sourceId;
    this._writeJSON(this._projectFile(p.id), p);
    return p;
  }

  updateProject(id, patch) {
    const p = this.getProject(id);
    if (!p) return null;
    for (const k of ['name', 'instructions', 'folder', 'memory']) if (k in patch) p[k] = patch[k];
    if ('knowledge' in patch) p.knowledge = cleanKnowledge(patch.knowledge);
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

function hintOf(key) {
  return `${key.slice(0, 7)}…${key.slice(-4)}`;
}

function safeSecret(name) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Bad secret name');
  return name;
}

// Project files: text documents every chat in the project can read.
const MAX_KNOWLEDGE = 400_000; // characters, all files together
function cleanKnowledge(list) {
  const out = [];
  let total = 0;
  for (const f of Array.isArray(list) ? list : []) {
    if (!f || typeof f.text !== 'string') continue;
    const text = f.text.slice(0, Math.max(0, MAX_KNOWLEDGE - total));
    if (!text) break;
    total += text.length;
    out.push({ name: String(f.name || 'file.txt').slice(0, 200), text });
  }
  return out;
}

module.exports = { Store, DEFAULT_SETTINGS, MAX_MEMORY, MAX_KNOWLEDGE };
