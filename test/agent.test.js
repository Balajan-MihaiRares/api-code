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
