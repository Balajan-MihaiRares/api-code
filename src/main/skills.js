'use strict';

// Skills are folders with a SKILL.md file of instructions (the same format
// Claude Code and the Claude app use). Kite keeps them in its own "skills"
// folder. Claude sees each skill's name and description, and loads the full
// instructions when a task needs them. A skill can also be "always on", which
// puts its instructions into every agent chat (Ponytail works like that).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const AdmZip = require('adm-zip');

function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const meta = {};
  if (!m) return { meta, body: text };
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value === '>' || value === '|' || value === '>-' || value === '|-') {
      const parts = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) parts.push(lines[++i].trim());
      value = parts.join(value.startsWith('>') ? ' ' : '\n');
    }
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    meta[kv[1]] = value;
  }
  return { meta, body: text.slice(m[0].length) };
}

function safeName(name) {
  return String(name || 'skill').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'skill';
}

class Skills {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.stateFile = path.join(dir, '.kite-skills.json');
  }

  _state() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch {
      return {};
    }
  }

  _saveState(s) {
    fs.writeFileSync(this.stateFile, JSON.stringify(s, null, 2));
  }

  // All installed skills: [{ name, description, enabled, alwaysOn, dir }]
  list() {
    const state = this._state();
    const out = [];
    for (const e of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const file = path.join(this.dir, e.name, 'SKILL.md');
      if (!fs.existsSync(file)) continue;
      const { meta } = parseFrontmatter(fs.readFileSync(file, 'utf8'));
      const st = state[e.name] || {};
      out.push({
        name: e.name,
        title: meta.name || e.name,
        description: (meta.description || '').slice(0, 1024),
        enabled: st.enabled !== false,
        alwaysOn: !!st.alwaysOn,
        source: st.source || null,
      });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  setOptions(name, { enabled, alwaysOn }) {
    const s = this._state();
    s[name] = { ...(s[name] || {}) };
    if (enabled !== undefined) s[name].enabled = !!enabled;
    if (alwaysOn !== undefined) s[name].alwaysOn = !!alwaysOn;
    this._saveState(s);
    return this.list();
  }

  remove(name) {
    const dir = path.join(this.dir, safeName(name));
    if (path.dirname(dir) !== this.dir) return this.list();
    fs.rmSync(dir, { recursive: true, force: true });
    const s = this._state();
    delete s[name];
    this._saveState(s);
    return this.list();
  }

  // Full instructions of one skill, plus the other files it comes with.
  load(name) {
    const dir = path.join(this.dir, safeName(name));
    const file = path.join(dir, 'SKILL.md');
    if (path.dirname(dir) !== this.dir || !fs.existsSync(file)) return null;
    const { body } = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    const files = [];
    const walk = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (files.length > 200) return;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), r);
        else if (r !== 'SKILL.md') files.push(r);
      }
    };
    walk(dir, '');
    return { name, body, files };
  }

  readSkillFile(name, rel) {
    const dir = path.join(this.dir, safeName(name));
    const target = path.resolve(dir, rel);
    const r = path.relative(dir, target);
    if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
    try {
      return fs.readFileSync(target, 'utf8').slice(0, 100_000);
    } catch {
      return null;
    }
  }

  // ---------- installing ----------

  // Copy every folder under `root` that has a SKILL.md into the skills folder.
  async _importTree(root, source) {
    const found = [];
    const walk = async (d, depth) => {
      if (depth > 6) return;
      let entries;
      try {
        entries = await fsp.readdir(d, { withFileTypes: true });
      } catch {
        return;
      }
      if (entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
        found.push(d);
        return;
      }
      for (const e of entries) if (e.isDirectory() && !['node_modules', '.git'].includes(e.name)) await walk(path.join(d, e.name), depth + 1);
    };
    await walk(root, 0);
    const state = this._state();
    const names = [];
    for (const d of found) {
      const { meta } = parseFrontmatter(await fsp.readFile(path.join(d, 'SKILL.md'), 'utf8'));
      const name = safeName(meta.name || path.basename(d));
      if (names.includes(name)) continue; // the same skill twice in one source: keep the first
      const dest = path.join(this.dir, name);
      fs.rmSync(dest, { recursive: true, force: true });
      await fsp.cp(d, dest, { recursive: true });
      state[name] = { ...(state[name] || {}), source };
      names.push(name);
    }
    this._saveState(state);
    return names;
  }

  async installFromFolder(folder) {
    return this._importTree(folder, folder);
  }

  async installFromZip(zipPath) {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-skill-'));
    try {
      new AdmZip(zipPath).extractAllTo(tmp, true);
      return await this._importTree(tmp, zipPath);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // Accepts https://github.com/owner/repo, optionally /tree/<branch>/<subfolder>.
  async installFromGitHub(url) {
    const m = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^/]+)(?:\/(.*))?)?\/?$/.exec(String(url || '').trim());
    if (!m) throw new Error('That does not look like a GitHub link. It should look like https://github.com/name/project');
    const [, owner, repo, branch, sub] = m;
    const zipUrl = `https://codeload.github.com/${owner}/${repo}/zip/${branch ? `refs/heads/${branch}` : 'HEAD'}`;
    const res = await fetch(zipUrl);
    if (!res.ok) throw new Error(`GitHub said ${res.status}. Check the link, and that the project is public.`);
    const buf = Buffer.from(await res.arrayBuffer());
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-skill-'));
    try {
      new AdmZip(buf).extractAllTo(tmp, true);
      const top = (await fsp.readdir(tmp))[0];
      const root = sub ? path.join(tmp, top, sub) : path.join(tmp, top);
      const names = await this._importTree(root, url);
      if (!names.length) throw new Error('No skills (SKILL.md files) were found in that project.');
      return names;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // Skills already installed for Claude Code on this computer.
  async importFromClaudeCode() {
    const base = path.join(os.homedir(), '.claude');
    const names = [];
    for (const sub of ['skills', path.join('plugins', 'cache'), path.join('plugins', 'marketplaces')]) {
      const d = path.join(base, sub);
      if (fs.existsSync(d)) names.push(...(await this._importTree(d, d)));
    }
    return [...new Set(names)];
  }
}

module.exports = { Skills, parseFrontmatter, safeName };
