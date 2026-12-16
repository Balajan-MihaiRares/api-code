'use strict';

// Tools that let Claude work with files in the project's folder, and run
// commands there. Every path Claude gives is checked so it can never reach
// outside that folder.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');

const MAX_READ_CHARS = 100_000;
const MAX_OUTPUT_CHARS = 30_000;
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next', '.cache']);

// Resolve a path Claude gave against the root, refusing anything outside it.
async function safePath(root, p) {
  if (typeof p !== 'string') throw new Error('path must be text');
  const rootReal = await fsp.realpath(root);
  const target = path.resolve(rootReal, p || '.');
  const rel = path.relative(rootReal, target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error('That path is outside the project folder.');
  }
  // Follow links for paths that already exist, and check again.
  let real = target;
  try {
    real = await fsp.realpath(target);
  } catch {
    // New file: check its nearest existing parent instead.
    let parent = path.dirname(target);
    while (parent !== path.dirname(parent)) {
      try {
        const pr = await fsp.realpath(parent);
        const r2 = path.relative(rootReal, pr);
        if (r2 === '..' || r2.startsWith(`..${path.sep}`) || path.isAbsolute(r2)) throw new Error('That path is outside the project folder.');
        break;
      } catch (e) {
        if (e.message.startsWith('That path')) throw e;
        parent = path.dirname(parent);
      }
    }
  }
  const relReal = path.relative(rootReal, real);
  if (relReal === '..' || relReal.startsWith(`..${path.sep}`) || path.isAbsolute(relReal)) {
    throw new Error('That path is outside the project folder.');
  }
  return target;
}

function clip(text, max) {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[... cut off: ${text.length - max} more characters ...]`;
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

// ---------- tool definitions (what Claude sees) ----------

const FILE_TOOLS = [
  {
    name: 'list_files',
    description: 'List files and folders in the project folder. Paths are relative to the project folder. Skips node_modules, .git and similar.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder to list, relative to the project folder. Default "."' },
        depth: { type: 'integer', description: 'How many levels deep to go (1-5). Default 2.' },
      },
      required: [],
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file from the project folder. Returns numbered lines. Use offset/limit for big files.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        offset: { type: 'integer', description: 'First line to read, from 1.' },
        limit: { type: 'integer', description: 'How many lines to read. Default 2000.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description: 'Search the text files in the project folder for a regular expression. Returns matching lines with file names and line numbers.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'JavaScript regular expression' },
        path: { type: 'string', description: 'Folder to search in. Default "."' },
        ignore_case: { type: 'boolean' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a file, or replace a file\'s whole contents, in the project folder. Creates missing folders. Prefer edit_file for small changes to existing files.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string', description: 'The full new file contents' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace one exact piece of text in a file. old_text must appear exactly once in the file; include enough surrounding text to make it unique.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'run_command',
    description:
      'Run a command in the project folder and return its output. On Windows it runs in PowerShell, elsewhere in bash. Times out after the given seconds (default 120, max 600). Do not start programs that wait for input or never exit.',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeout_seconds: { type: 'integer' },
      },
      required: ['command'],
    },
  },
];

// Small runtime check of a tool's input against its schema (needed because
// streamed tool inputs are not validated by the API).
function validateInput(schema, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Input must be an object.';
  for (const k of schema.required || []) if (!(k in input)) return `Missing "${k}".`;
  for (const [k, v] of Object.entries(input)) {
    const prop = (schema.properties || {})[k];
    if (!prop || !prop.type) continue;
    const t = prop.type;
    if (t === 'string' && typeof v !== 'string') return `"${k}" must be text.`;
    if (t === 'integer' && !Number.isInteger(v)) return `"${k}" must be a whole number.`;
    if (t === 'boolean' && typeof v !== 'boolean') return `"${k}" must be true or false.`;
  }
  return null;
}

// Which tools change things (and so may need the user's OK).
function kindOf(name) {
  if (name === 'write_file' || name === 'edit_file') return 'edit';
  if (name === 'run_command') return 'command';
  return 'read';
}

// ---------- tool implementations ----------

async function listFiles(root, { path: p = '.', depth = 2 }) {
  const start = await safePath(root, p);
  const maxDepth = Math.max(1, Math.min(5, depth || 2));
  const lines = [];
  let count = 0;
  async function walk(dir, level, prefix) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (e) {
      lines.push(`${prefix}[cannot read: ${e.code || e.message}]`);
      return;
    }
    entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (count++ > 1500) {
        lines.push(`${prefix}[... more not shown ...]`);
        return;
      }
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) {
          lines.push(`${prefix}${e.name}/ (skipped)`);
          continue;
        }
        lines.push(`${prefix}${e.name}/`);
        if (level < maxDepth) await walk(path.join(dir, e.name), level + 1, `${prefix}  `);
      } else {
        lines.push(`${prefix}${e.name}`);
      }
    }
  }
  await walk(start, 1, '');
  return lines.length ? lines.join('\n') : '(empty folder)';
}

async function readFile(root, { path: p, offset = 1, limit = 2000 }) {
  const file = await safePath(root, p);
  const buf = await fsp.readFile(file);
  if (looksBinary(buf)) return `"${p}" is a binary file (${buf.length} bytes) and can't be shown as text.`;
  const all = buf.toString('utf8').split(/\r?\n/);
  const from = Math.max(1, offset || 1);
  const slice = all.slice(from - 1, from - 1 + Math.max(1, limit || 2000));
  const width = String(from + slice.length).length;
  const body = slice.map((l, i) => `${String(from + i).padStart(width)}\t${l}`).join('\n');
  const more = from - 1 + slice.length < all.length ? `\n\n[${all.length} lines in total; read more with offset ${from + slice.length}]` : '';
  return clip(body, MAX_READ_CHARS) + more;
}

async function searchFiles(root, { pattern, path: p = '.', ignore_case: ic }) {
  let re;
  try {
    re = new RegExp(pattern, ic ? 'i' : '');
  } catch (e) {
    return `Bad pattern: ${e.message}`;
  }
  const start = await safePath(root, p);
  const rootReal = await fsp.realpath(root);
  const out = [];
  let files = 0;
  async function walk(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= 300 || files > 5000) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(full);
        continue;
      }
      files++;
      let buf;
      try {
        const st = await fsp.stat(full);
        if (st.size > 2_000_000) continue;
        buf = await fsp.readFile(full);
      } catch {
        continue;
      }
      if (looksBinary(buf)) continue;
      const lines = buf.toString('utf8').split(/\r?\n/);
      lines.forEach((l, i) => {
        if (out.length < 300 && re.test(l)) out.push(`${path.relative(rootReal, full)}:${i + 1}: ${l.slice(0, 300)}`);
      });
    }
  }
  const st = await fsp.stat(start);
  if (st.isFile()) {
    const lines = (await fsp.readFile(start, 'utf8')).split(/\r?\n/);
    lines.forEach((l, i) => re.test(l) && out.push(`${p}:${i + 1}: ${l.slice(0, 300)}`));
  } else await walk(start);
  if (!out.length) return 'No matches.';
  return out.join('\n') + (out.length >= 300 ? '\n[stopped at 300 matches]' : '');
}

async function writeFile(root, { path: p, content }) {
  const file = await safePath(root, p);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const existed = fs.existsSync(file);
  await fsp.writeFile(file, content, 'utf8');
  return `${existed ? 'Replaced' : 'Created'} ${p} (${content.split('\n').length} lines).`;
}

async function editFile(root, { path: p, old_text: oldText, new_text: newText }) {
  const file = await safePath(root, p);
  const text = await fsp.readFile(file, 'utf8');
  // Accept Windows line endings in the file even if Claude used \n.
  let haystack = text;
  let needle = oldText;
  let replacement = newText;
  if (!text.includes(oldText) && text.includes('\r\n')) {
    needle = oldText.replace(/\r?\n/g, '\r\n');
    replacement = newText.replace(/\r?\n/g, '\r\n');
  }
  const first = haystack.indexOf(needle);
  if (first === -1) return { error: `The text to replace was not found in ${p}. Read the file again and copy the text exactly.` };
  if (haystack.indexOf(needle, first + 1) !== -1) return { error: `The text to replace appears more than once in ${p}. Include more surrounding text.` };
  await fsp.writeFile(file, haystack.slice(0, first) + replacement + haystack.slice(first + needle.length), 'utf8');
  return `Edited ${p}.`;
}

function runCommand(root, { command, timeout_seconds: t }, signal) {
  const timeout = Math.max(1, Math.min(600, t || 120)) * 1000;
  const isWin = process.platform === 'win32';
  const shell = isWin ? 'powershell.exe' : '/bin/bash';
  const args = isWin ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command] : ['-lc', command];
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(shell, args, { cwd: root, windowsHide: true, env: process.env });
    const add = (d) => {
      out += d.toString();
      if (out.length > MAX_OUTPUT_CHARS * 2) out = out.slice(-MAX_OUTPUT_CHARS * 2);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    let timedOut = false;
    const kill = () => {
      try {
        if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
        else child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeout);
    const onAbort = () => kill();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ error: `Could not start the command: ${e.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      const body = clip(out.trim() || '(no output)', MAX_OUTPUT_CHARS);
      if (timedOut) resolve({ error: `Timed out after ${timeout / 1000}s. Output so far:\n${body}` });
      else if (code !== 0) resolve({ error: `Exit code ${code}.\n${body}` });
      else resolve(body);
    });
  });
}

// Run a file tool. Returns a string, or { error } for a failure Claude should see.
async function runFileTool(root, name, input, signal) {
  if (!root) return { error: 'This chat has no project folder. Choose a folder in the project settings first.' };
  try {
    switch (name) {
      case 'list_files':
        return await listFiles(root, input);
      case 'read_file':
        return await readFile(root, input);
      case 'search_files':
        return await searchFiles(root, input);
      case 'write_file':
        return await writeFile(root, input);
      case 'edit_file':
        return await editFile(root, input);
      case 'run_command':
        return await runCommand(root, input, signal);
      default:
        return { error: `Unknown tool ${name}` };
    }
  } catch (e) {
    if (e.code === 'ENOENT') return { error: `Not found: ${input.path || ''}` };
    return { error: e.message };
  }
}

module.exports = { FILE_TOOLS, runFileTool, validateInput, kindOf, safePath };
