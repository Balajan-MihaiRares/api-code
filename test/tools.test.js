'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runFileTool, validateInput, FILE_TOOLS, kindOf } = require('../src/main/tools');

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-tools-'));
  fs.writeFileSync(path.join(d, 'a.txt'), 'hello\nworld\n');
  fs.mkdirSync(path.join(d, 'sub'));
  fs.writeFileSync(path.join(d, 'sub', 'b.lua'), 'local x = 1\nprint(x)\n');
  return d;
}

test('lists, reads and searches inside the folder', async () => {
  const d = tmp();
  const list = await runFileTool(d, 'list_files', {});
  assert.match(list, /a\.txt/);
  assert.match(list, /sub\//);
  assert.match(list, /b\.lua/);
  assert.match(await runFileTool(d, 'read_file', { path: 'a.txt' }), /1\thello/);
  assert.match(await runFileTool(d, 'search_files', { pattern: 'print' }), /sub[\\/]b\.lua:2/);
});

test('writes and edits files', async () => {
  const d = tmp();
  assert.match(await runFileTool(d, 'write_file', { path: 'new/c.txt', content: 'one\ntwo' }), /Created/);
  assert.strictEqual(fs.readFileSync(path.join(d, 'new', 'c.txt'), 'utf8'), 'one\ntwo');
  assert.match(await runFileTool(d, 'edit_file', { path: 'new/c.txt', old_text: 'two', new_text: 'three' }), /Edited/);
  assert.strictEqual(fs.readFileSync(path.join(d, 'new', 'c.txt'), 'utf8'), 'one\nthree');
  const dup = await runFileTool(d, 'edit_file', { path: 'a.txt', old_text: 'o', new_text: 'x' });
  assert.ok(dup.error && /more than once/.test(dup.error));
});

test('refuses paths outside the project folder', async () => {
  const d = tmp();
  for (const p of ['../evil.txt', '/etc/passwd', 'sub/../../x']) {
    const r = await runFileTool(d, 'write_file', { path: p, content: 'x' });
    assert.ok(r.error && /outside/.test(r.error), p);
  }
  const link = path.join(d, 'link');
  fs.symlinkSync(os.tmpdir(), link);
  const r = await runFileTool(d, 'read_file', { path: 'link/whatever' });
  assert.ok(r.error, 'symlink escape refused');
});

test('runs a command in the folder', async () => {
  const d = tmp();
  const out = await runFileTool(d, 'run_command', { command: 'ls' });
  assert.match(out, /a\.txt/);
  const bad = await runFileTool(d, 'run_command', { command: 'exit 3' });
  assert.match(bad.error, /Exit code 3/);
});

test('no folder means no file tools', async () => {
  const r = await runFileTool(null, 'list_files', {});
  assert.ok(r.error);
});

test('validates tool input against the schema', () => {
  const write = FILE_TOOLS.find((t) => t.name === 'write_file').input_schema;
  assert.strictEqual(validateInput(write, { path: 'a', content: 'b' }), null);
  assert.match(validateInput(write, { path: 'a' }), /Missing "content"/);
  assert.match(validateInput(write, { path: 1, content: 'x' }), /must be text/);
  assert.strictEqual(kindOf('edit_file'), 'edit');
  assert.strictEqual(kindOf('run_command'), 'command');
  assert.strictEqual(kindOf('read_file'), 'read');
});
