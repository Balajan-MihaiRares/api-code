'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildSystemPrompt } = require('../src/main/agent');
const { buildMessages } = require('../src/main/claude');
const { findClaudeDesktopServers } = require('../src/main/mcp');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('system prompt carries project, memory, skills and always-on skills', () => {
  const s = buildSystemPrompt({
    mode: 'agent',
    project: { name: 'Obby', folder: 'C:\\games\\obby', instructions: 'Use Luau.', memory: 'Spawn is at 0,0,0', knowledge: [{ name: 'design.md', text: 'Ten levels.' }] },
    folder: 'C:\\games\\obby',
    memory: { enabled: true, writable: true, text: 'Mihai likes short answers.' },
    customInstructions: 'Call me Mihai.',
    skills: [{ name: 'ponytail', description: 'Lazy senior dev' }],
    alwaysOn: [{ name: 'ponytail', body: 'Write one line.' }],
    now: new Date('2026-12-16T12:00:00Z'),
  });
  for (const part of ['Obby', 'C:\\games\\obby', 'Use Luau.', 'Spawn is at 0,0,0', '- ponytail: Lazy senior dev', '<always_on_skill name="ponytail">', 'Agent mode is on', 'Mihai likes short answers.', 'remember', 'Call me Mihai.', '<file name="design.md">', 'Ten levels.']) {
    assert.ok(s.includes(part), part);
  }
});

test('a stopped task gets "stopped" results for unanswered tool calls', () => {
  const msgs = buildMessages([
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'read_file', input: {} }, { type: 'tool_use', id: 't2', name: 'read_file', input: {} }] },
    { role: 'user', kind: 'tool_results', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
    { role: 'user', content: [{ type: 'text', text: 'continue' }] },
  ]);
  assert.strictEqual(msgs.length, 5);
  assert.deepStrictEqual(msgs[2].content.map((b) => b.tool_use_id), ['t2']);
  assert.ok(msgs[2].content[0].is_error);
});

test('imports add-ons from the Claude desktop app config and extensions', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-desktop-'));
  fs.writeFileSync(path.join(base, 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { Roblox_Studio: { command: 'C:\\rbx\\mcp.exe', args: ['--stdio'] } } }));
  const ext = path.join(base, 'Claude Extensions', 'ant.dir.blender');
  fs.mkdirSync(ext, { recursive: true });
  fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({ display_name: 'Blender', server: { mcp_config: { command: 'uvx', args: ['blender-mcp', '--port', '${user_config.port}'], env: { DIR: '${__dirname}' } } }, user_config: { port: { default: 9876 } } }));
  const found = findClaudeDesktopServers(base);
  assert.strictEqual(found.length, 2);
  assert.deepStrictEqual(found[0], { name: 'Roblox_Studio', command: 'C:\\rbx\\mcp.exe', args: ['--stdio'], env: {}, from: 'Claude app settings' });
  assert.strictEqual(found[1].name, 'Blender');
  assert.deepStrictEqual(found[1].args, ['blender-mcp', '--port', '9876']);
  assert.strictEqual(found[1].env.DIR, ext);
});

test('without memory or folder the prompt says so and offers no memory tools', () => {
  const s = buildSystemPrompt({ mode: 'agent', memory: { enabled: false } });
  assert.ok(!s.includes('<memory>'));
  assert.ok(s.includes('No working folder is set'));
  const r = buildSystemPrompt({ mode: 'chat', memory: { enabled: true, writable: false, text: '' } });
  assert.ok(r.includes('You cannot change it.'));
});

test('add-ons are found in the Store version of the Claude app, Claude Code, and pasted settings', () => {
  const { McpManager, parseServerConfig } = require('../src/main/mcp');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-mcp-'));
  const storeDir = path.join(root, 'store', 'Claude');
  const missing = path.join(root, 'nothing-here');
  fs.mkdirSync(storeDir, { recursive: true });
  fs.writeFileSync(path.join(storeDir, 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { Roblox_Studio: { command: 'C:\\\\Roblox\\\\mcp.exe', args: ['--stdio'] } } }));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { blender: { command: 'uvx', args: ['blender-mcp'] } } }));
  const m = new McpManager(path.join(root, 'addons.json'));
  const r = m.importFromClaudeDesktop([missing, storeDir], home);
  assert.deepStrictEqual(r.added.sort(), ['Roblox_Studio', 'blender']);
  assert.strictEqual(r.report.find((x) => x.where === missing).exists, false);
  assert.strictEqual(m.importFromClaudeDesktop([storeDir], home).added.length, 0);

  assert.strictEqual(parseServerConfig('{"mcpServers":{"a":{"command":"x"}}}')[0].name, 'a');
  assert.strictEqual(parseServerConfig('"b": {"command":"y","args":["1"]}')[0].args[0], '1');
  assert.strictEqual(parseServerConfig('{"command":"z"}', 'Mine')[0].name, 'Mine');
  assert.throws(() => parseServerConfig('{"web":{"url":"https://x"}}'), /online server/);
  assert.throws(() => parseServerConfig('hello'), /valid add-on setting/);
});

test('a uv-type extension (Blender) is started with uv run, from a Claude-Data folder', () => {
  const { findClaudeDesktopServers } = require('../src/main/mcp');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-uv-'));
  const dir = path.join(base, 'Claude Extensions', 'ant.dir.gh.blender.blender-mcp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: 'blender-mcp', display_name: 'Blender', server: { type: 'uv' } }));
  const [s] = findClaudeDesktopServers(base);
  assert.deepStrictEqual([s.name, s.command, s.args, s.cwd], ['Blender', 'uv', ['run', '--directory', dir, 'blender-mcp'], dir]);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ display_name: 'Blender', server: { type: 'uv', entry_point: 'src/server.py' } }));
  assert.deepStrictEqual(findClaudeDesktopServers(base)[0].args, ['run', '--directory', dir, 'src/server.py']);
});

test("Test shows what a failing add-on printed before it stopped", async () => {
  const { McpManager } = require('../src/main/mcp');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kite-err-')), 'addons.json');
  const m = new McpManager(file);
  m.upsert({ name: 'Broken', command: 'node', args: ['-e', "console.error('ModuleNotFoundError: No module named blender_mcp'); process.exit(1)"] });
  await assert.rejects(m.connect('Broken'), /What the add-on said:\nModuleNotFoundError: No module named blender_mcp/);
});
