'use strict';

// Add-ons (MCP servers) that run on this computer, such as Roblox Studio or
// Blender. Kite starts them, asks which tools they offer, and passes those
// tools to Claude in agent mode. They can be imported from the Claude
// desktop app's own settings, so nothing has to be typed in.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport, getDefaultEnvironment } = require('@modelcontextprotocol/sdk/client/stdio.js');

function claudeDesktopDir() {
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Claude');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude');
  return path.join(os.homedir(), '.config', 'Claude');
}

function toolSafe(s) {
  return String(s).replace(/[^a-zA-Z0-9_-]+/g, '_');
}

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// Read add-ons from the Claude desktop app: its config file, and its
// installed desktop extensions. Returns [{ name, command, args, env, cwd }].
function findClaudeDesktopServers(baseDir = claudeDesktopDir()) {
  const found = [];
  const cfg = readJSON(path.join(baseDir, 'claude_desktop_config.json'), {});
  for (const [name, s] of Object.entries(cfg.mcpServers || {})) {
    if (s && s.command) found.push({ name, command: s.command, args: s.args || [], env: s.env || {}, from: 'Claude app settings' });
  }
  const extDir = path.join(baseDir, 'Claude Extensions');
  const settingsDir = path.join(baseDir, 'Claude Extensions Settings');
  if (fs.existsSync(extDir)) {
    for (const id of fs.readdirSync(extDir)) {
      const dir = path.join(extDir, id);
      const manifest = readJSON(path.join(dir, 'manifest.json'), null);
      const mc = manifest && manifest.server && manifest.server.mcp_config;
      if (!mc || !mc.command) continue;
      const settings = readJSON(path.join(settingsDir, `${id}.json`), {});
      if (settings.isEnabled === false) continue;
      const user = settings.userConfig || {};
      const fill = (v) =>
        String(v)
          .replace(/\$\{__dirname\}/g, dir)
          .replace(/\$\{HOME\}/g, os.homedir())
          .replace(/\$\{user_config\.([^}]+)\}/g, (_, k) => {
            const val = user[k] !== undefined ? user[k] : manifest.user_config && manifest.user_config[k] && manifest.user_config[k].default;
            return Array.isArray(val) ? val.join(',') : val === undefined ? '' : String(val);
          });
      const env = {};
      for (const [k, v] of Object.entries(mc.env || {})) env[k] = fill(v);
      found.push({
        name: manifest.display_name || manifest.name || id,
        command: fill(mc.command),
        args: (mc.args || []).map(fill),
        env,
        cwd: dir,
        from: 'Claude app extension',
      });
    }
  }
  return found;
}

class McpManager {
  constructor(file) {
    this.file = file;
    this.conns = new Map(); // name -> { client, tools, status, error }
  }

  // ---------- saved list ----------

  list() {
    return readJSON(this.file, []).map((s) => {
      const c = this.conns.get(s.name);
      return { ...s, status: c ? c.status : 'off', error: c && c.error, toolCount: c && c.tools ? c.tools.length : 0 };
    });
  }

  _save(list) {
    fs.writeFileSync(this.file, JSON.stringify(list.map(({ status, error, toolCount, ...rest }) => rest), null, 2));
  }

  upsert(server) {
    const list = readJSON(this.file, []);
    const i = list.findIndex((s) => s.name === server.name);
    const clean = {
      name: String(server.name || '').trim().slice(0, 60),
      command: String(server.command || '').trim(),
      args: Array.isArray(server.args) ? server.args.map(String) : [],
      env: server.env || {},
      cwd: server.cwd || undefined,
      enabled: server.enabled !== false,
      autoApprove: !!server.autoApprove,
      from: server.from,
    };
    if (!clean.name || !clean.command) throw new Error('An add-on needs a name and a command.');
    if (i >= 0) list[i] = { ...list[i], ...clean };
    else list.push(clean);
    this._save(list);
    this.disconnect(clean.name);
    return this.list();
  }

  setOptions(name, opts) {
    const list = readJSON(this.file, []);
    const s = list.find((x) => x.name === name);
    if (!s) return this.list();
    if (opts.enabled !== undefined) s.enabled = !!opts.enabled;
    if (opts.autoApprove !== undefined) s.autoApprove = !!opts.autoApprove;
    this._save(list);
    if (s.enabled === false) this.disconnect(name);
    return this.list();
  }

  remove(name) {
    this.disconnect(name);
    this._save(readJSON(this.file, []).filter((s) => s.name !== name));
    return this.list();
  }

  importFromClaudeDesktop() {
    const found = findClaudeDesktopServers();
    const list = readJSON(this.file, []);
    const added = [];
    for (const f of found) {
      if (list.some((s) => s.name === f.name)) continue;
      list.push({ ...f, enabled: true, autoApprove: false });
      added.push(f.name);
    }
    this._save(list);
    return { added, list: this.list() };
  }

  // ---------- running ----------

  async connect(name) {
    const existing = this.conns.get(name);
    if (existing && existing.status === 'on') return existing;
    if (existing && existing.pending) return existing.pending;
    const s = readJSON(this.file, []).find((x) => x.name === name);
    if (!s) throw new Error(`No add-on called ${name}`);
    const entry = { status: 'starting', tools: [] };
    this.conns.set(name, entry);
    entry.pending = (async () => {
      try {
        let command = s.command;
        const env = { ...getDefaultEnvironment(), ...process.env, ...(s.env || {}) };
        // Many add-ons are started with "node". If Node.js isn't installed,
        // use the copy of Node that is built into Kite.
        if (command === 'node') {
          command = process.execPath;
          env.ELECTRON_RUN_AS_NODE = '1';
        }
        const transport = new StdioClientTransport({ command, args: s.args || [], env, cwd: s.cwd, stderr: 'pipe' });
        let stderr = '';
        if (transport.stderr) transport.stderr.on('data', (d) => (stderr = (stderr + d.toString()).slice(-2000)));
        const client = new Client({ name: 'kite', version: '0.2.0' });
        await withTimeout(client.connect(transport), 60_000, 'The add-on took too long to start.');
        const { tools } = await withTimeout(client.listTools(), 30_000, 'The add-on did not list its tools.');
        entry.client = client;
        entry.tools = tools || [];
        entry.status = 'on';
        entry.error = null;
        transport.onclose = () => {
          entry.status = 'off';
        };
        entry.stderr = () => stderr;
        return entry;
      } catch (e) {
        entry.status = 'error';
        entry.error = e.message;
        throw e;
      } finally {
        entry.pending = null;
      }
    })();
    return entry.pending;
  }

  disconnect(name) {
    const c = this.conns.get(name);
    if (c && c.client) c.client.close().catch(() => {});
    this.conns.delete(name);
  }

  closeAll() {
    for (const name of [...this.conns.keys()]) this.disconnect(name);
  }

  // Start every enabled add-on and return the Claude tool definitions for
  // them, plus a map from tool name back to (server, tool).
  async toolsForClaude(onStatus) {
    const defs = [];
    const map = new Map();
    for (const s of readJSON(this.file, []).filter((x) => x.enabled !== false)) {
      try {
        const c = await this.connect(s.name);
        for (const t of c.tools) {
          let name = `${toolSafe(s.name)}__${toolSafe(t.name)}`.slice(0, 64);
          while (map.has(name)) name = `${name.slice(0, 60)}_${map.size}`;
          map.set(name, { server: s.name, tool: t.name, autoApprove: !!s.autoApprove });
          defs.push({
            name,
            description: `[${s.name}] ${t.description || t.name}`.slice(0, 4000),
            input_schema: t.inputSchema && t.inputSchema.type === 'object' ? t.inputSchema : { type: 'object', properties: {} },
          });
        }
      } catch (e) {
        if (onStatus) onStatus(`Couldn't start the ${s.name} add-on: ${e.message}`);
      }
    }
    return { defs, map };
  }

  // Call an add-on's tool. Returns content blocks for a tool_result.
  async call(server, tool, args, signal) {
    const c = await this.connect(server);
    const res = await c.client.callTool({ name: tool, arguments: args || {} }, undefined, { signal, timeout: 300_000 });
    const blocks = [];
    for (const item of res.content || []) {
      if (item.type === 'text') blocks.push({ type: 'text', text: item.text.slice(0, 100_000) });
      else if (item.type === 'image' && ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(item.mimeType)) {
        blocks.push({ type: 'image', source: { type: 'base64', media_type: item.mimeType, data: item.data } });
      } else if (item.type === 'resource' && item.resource && item.resource.text) {
        blocks.push({ type: 'text', text: item.resource.text.slice(0, 100_000) });
      } else blocks.push({ type: 'text', text: `[${item.type} content]` });
    }
    if (!blocks.length) blocks.push({ type: 'text', text: '(no output)' });
    return { content: blocks, isError: !!res.isError };
  }
}

function withTimeout(promise, ms, message) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new Error(message)), ms)))]).finally(() => clearTimeout(t));
}

module.exports = { McpManager, findClaudeDesktopServers, claudeDesktopDir };
