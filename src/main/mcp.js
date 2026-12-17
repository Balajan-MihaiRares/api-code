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

// Every place a Claude desktop app might keep its settings. On Windows the
// Microsoft Store version of the app keeps them somewhere else than the
// regular installer does.
function claudeDesktopDirs() {
  const dirs = [claudeDesktopDir()];
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const pkgs = path.join(local, 'Packages');
    try {
      for (const d of fs.readdirSync(pkgs)) {
        if (/^(Claude|Anthropic)/i.test(d)) dirs.push(path.join(pkgs, d, 'LocalCache', 'Roaming', 'Claude'));
      }
    } catch {
      /* no Store packages */
    }
    // The Store app can also keep its data in %LOCALAPPDATA%\Claude-Data\<package>.
    try {
      const data = path.join(local, 'Claude-Data');
      for (const d of fs.readdirSync(data)) dirs.push(path.join(data, d));
    } catch {
      /* none */
    }
  }
  return [...new Set(dirs)];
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
  if (fs.existsSync(extDir)) {
    for (const id of fs.readdirSync(extDir)) {
      const s = extensionServer(path.join(extDir, id));
      if (s) found.push(s);
    }
  }
  return found;
}

// One installed Claude app extension, read from its folder. Returns null if
// it can't be started or is turned off in the Claude app.
function extensionServer(dir) {
  const id = path.basename(dir);
  const manifest = readJSON(path.join(dir, 'manifest.json'), null);
  let mc = manifest && manifest.server && manifest.server.mcp_config;
  // Extensions of type "uv" are run by the host with `uv run` in their folder.
  if (manifest && manifest.server && manifest.server.type === 'uv' && !(mc && mc.command)) {
    const entry = manifest.server.entry_point || id.split('.').pop();
    mc = { command: 'uv', args: ['run', '--directory', '${__dirname}', entry], env: (mc && mc.env) || {} };
  }
  if (!mc || !mc.command) return null;
  const settings = readJSON(path.join(path.dirname(path.dirname(dir)), 'Claude Extensions Settings', `${id}.json`), {});
  if (settings.isEnabled === false) return null;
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
  return {
    name: manifest.display_name || manifest.name || id,
    command: fill(mc.command),
    args: (mc.args || []).map(fill),
    env,
    cwd: dir,
    from: 'Claude app extension',
  };
}

// The Claude app brings its own uv, so people often don't have it on PATH.
// Look in the places uv's installers put it.
function findUv(env = process.env) {
  const exe = process.platform === 'win32' ? 'uv.exe' : 'uv';
  const home = os.homedir();
  const dirs = [...String(env.PATH || env.Path || '').split(path.delimiter)];
  if (env.UV_INSTALL_DIR) dirs.push(env.UV_INSTALL_DIR);
  dirs.push(path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin'));
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    dirs.push(path.join(local, 'Programs', 'uv'), path.join(local, 'Microsoft', 'WinGet', 'Links'), path.join(home, 'anaconda3', 'Scripts'));
  }
  for (const d of dirs) {
    if (d && fs.existsSync(path.join(d, exe))) return path.join(d, exe);
  }
  return null;
}

// Servers set up in Claude Code (~/.claude.json) for all projects.
function findClaudeCodeServers(home = os.homedir()) {
  const cfg = readJSON(path.join(home, '.claude.json'), {});
  const found = [];
  for (const [name, s] of Object.entries(cfg.mcpServers || {})) {
    if (s && s.command) found.push({ name, command: s.command, args: s.args || [], env: s.env || {}, from: 'Claude Code settings' });
  }
  return found;
}

// Turn pasted text into servers. Accepts the whole config file
// ({"mcpServers": {...}}), just the {"name": {...}} part, or one server
// ({"command": "...", "args": [...]}).
function parseServerConfig(text, fallbackName = 'My add-on') {
  let data;
  try {
    data = JSON.parse(String(text).trim());
  } catch {
    // People often paste a fragment like  "blender": { ... }  without the braces.
    try {
      data = JSON.parse(`{${String(text).trim().replace(/,\s*$/, '')}}`);
    } catch {
      throw new Error("That doesn't look like a valid add-on setting. Paste the whole block, starting with { and ending with }.");
    }
  }
  if (data && data.mcpServers) data = data.mcpServers;
  if (data && typeof data.command === 'string') data = { [fallbackName]: data };
  const out = [];
  for (const [name, sv] of Object.entries(data || {})) {
    if (!sv || typeof sv !== 'object') continue;
    if (typeof sv.command !== 'string' || !sv.command.trim()) {
      if (sv.url) throw new Error(`"${name}" is an online server (it has a web address), which Kite can't connect to yet. Kite works with add-ons that run on this computer.`);
      continue;
    }
    out.push({ name, command: sv.command, args: Array.isArray(sv.args) ? sv.args.map(String) : [], env: sv.env && typeof sv.env === 'object' ? sv.env : {}, from: 'Pasted' });
  }
  if (!out.length) throw new Error('No add-on found in that text. It should have a "command" for each add-on.');
  return out;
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

  // Reads the Claude app's (and Claude Code's) settings. `report` says where
  // Kite looked, so that when nothing is found the person can see why.
  importFromClaudeDesktop(dirs = claudeDesktopDirs(), home = os.homedir()) {
    const report = [];
    const found = [];
    for (const dir of dirs) {
      const exists = fs.existsSync(dir);
      const here = exists ? findClaudeDesktopServers(dir) : [];
      report.push({ where: dir, exists, servers: here.map((x) => x.name) });
      found.push(...here);
    }
    const code = findClaudeCodeServers(home);
    report.push({ where: path.join(home, '.claude.json'), exists: fs.existsSync(path.join(home, '.claude.json')), servers: code.map((x) => x.name) });
    found.push(...code);
    return { ...this.addServers(found), report };
  }

  addServers(servers) {
    const list = readJSON(this.file, []);
    const added = [];
    const skipped = [];
    for (const f of servers) {
      if (list.some((s) => s.name === f.name)) {
        skipped.push(f.name);
        continue;
      }
      list.push({ ...f, enabled: true, autoApprove: false });
      added.push(f.name);
    }
    this._save(list);
    return { added, skipped, list: this.list() };
  }

  importFromText(text, name) {
    return this.addServers(parseServerConfig(text, name));
  }

  // ---------- running ----------

  async connect(name) {
    const existing = this.conns.get(name);
    if (existing && existing.status === 'on') return existing;
    if (existing && existing.pending) return existing.pending;
    let s = readJSON(this.file, []).find((x) => x.name === name);
    if (!s) throw new Error(`No add-on called ${name}`);
    const entry = { status: 'starting', tools: [] };
    this.conns.set(name, entry);
    let transport;
    let stderr = '';
    entry.pending = (async () => {
      try {
        // Re-read Claude app extensions, so a fix in how Kite starts them
        // applies without removing and importing the add-on again.
        const ext = s.from === 'Claude app extension' && s.cwd ? extensionServer(s.cwd) : null;
        if (ext) s = { ...s, command: ext.command, args: ext.args, env: { ...ext.env, ...(s.env || {}) } };
        let command = s.command;
        const env = { ...getDefaultEnvironment(), ...process.env, ...(s.env || {}) };
        if (command === 'uv' || command === 'uvx') {
          const uv = findUv(env);
          if (!uv) throw new Error('This add-on needs a program called uv, which isn\'t on this computer. Install it from https://docs.astral.sh/uv/ and then click Test again.');
          command = command === 'uvx' ? path.join(path.dirname(uv), path.basename(uv).replace(/^uv/, 'uvx')) : uv;
        }
        // Many add-ons are started with "node". If Node.js isn't installed,
        // use the copy of Node that is built into Kite.
        if (command === 'node') {
          command = process.execPath;
          env.ELECTRON_RUN_AS_NODE = '1';
        }
        transport = new StdioClientTransport({ command, args: s.args || [], env, cwd: s.cwd, stderr: 'pipe' });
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
        // The add-on's own error output usually says why it stopped.
        const why = stderr.trim().split(/\r?\n/).slice(-8).join('\n');
        const err = why ? new Error(`${e.message}\n\nWhat the add-on said:\n${why}`) : e;
        entry.status = 'error';
        entry.error = err.message;
        if (transport) transport.close().catch(() => {});
        throw err;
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

module.exports = { McpManager, findClaudeDesktopServers, extensionServer, findUv, findClaudeCodeServers, parseServerConfig, claudeDesktopDir, claudeDesktopDirs };
