'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const { Store } = require('../src/main/store');
const { importFile, writeBackup } = require('../src/main/importer');
const { buildMessages } = require('../src/main/claude');

const fakeCrypt = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kite-imp-'));

function claudeExport(dir) {
  const zip = new AdmZip();
  const conversations = [
    {
      uuid: 'c1',
      name: 'Obby ideas',
      created_at: '2026-11-01T10:00:00Z',
      updated_at: '2026-11-01T10:05:00Z',
      account: { uuid: 'a1' },
      chat_messages: [
        { uuid: 'm1', sender: 'human', text: 'Give me obby ideas', content: [{ type: 'text', text: 'Give me obby ideas' }], attachments: [{ file_name: 'notes.txt', extracted_content: 'Lava level' }], files: [], created_at: '2026-11-01T10:00:00Z' },
        { uuid: 'm2', sender: 'assistant', text: '', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Try a lava run.' }], created_at: '2026-11-01T10:01:00Z' },
        { uuid: 'm3', sender: 'assistant', text: 'And a maze.', content: [], created_at: '2026-11-01T10:02:00Z' },
        { uuid: 'm4', sender: 'human', text: '', content: [{ type: 'tool_result', content: [] }], created_at: '2026-11-01T10:03:00Z' },
      ],
    },
    { uuid: 'c2', name: '', created_at: '2026-11-02T10:00:00Z', chat_messages: [] },
  ];
  const projects = [
    { uuid: 'p1', name: 'Roblox game', description: 'An obby', prompt_template: 'Use Luau.', docs: [{ filename: 'design.md', content: 'Ten levels' }] },
    { uuid: 'p2', name: 'How to use Claude', is_starter_project: true, prompt_template: '', docs: [] },
  ];
  const memories = [{ conversations_memory: 'Mihai builds Roblox games.', project_memories: { p1: 'Level 3 is done.' }, account_uuid: 'a1' }];
  zip.addFile('data-2026/conversations.json', Buffer.from(JSON.stringify(conversations)));
  zip.addFile('data-2026/projects.json', Buffer.from(JSON.stringify(projects)));
  zip.addFile('data-2026/memories.json', Buffer.from(JSON.stringify(memories)));
  zip.addFile('data-2026/users.json', Buffer.from('[]'));
  const file = path.join(dir, 'export.zip');
  zip.writeZip(file);
  return file;
}

test('imports chats, projects and memory from a Claude account export, once', () => {
  const store = new Store(tmp(), fakeCrypt);
  const file = claudeExport(tmp());
  const r = importFile(file, store);
  assert.deepStrictEqual({ chats: r.chats, projects: r.projects, memory: r.memory }, { chats: 1, projects: 1, memory: true });

  const chat = store.getConversation(store.listConversations()[0].id);
  assert.strictEqual(chat.title, 'Obby ideas');
  assert.strictEqual(chat.messages.length, 2);
  assert.strictEqual(chat.messages[0].role, 'user');
  assert.ok(chat.messages[0].content.some((b) => b.text.includes('Lava level')));
  assert.strictEqual(chat.messages[1].content[0].text, 'Try a lava run.\n\nAnd a maze.');
  // The imported chat can be continued: it replays as plain text turns.
  const replay = buildMessages(chat.messages);
  assert.deepStrictEqual(replay.map((m) => m.role), ['user', 'assistant']);

  const project = store.getProject(store.listProjects()[0].id);
  assert.strictEqual(project.name, 'Roblox game');
  assert.ok(project.instructions.includes('Use Luau.'));
  assert.strictEqual(project.memory, 'Level 3 is done.');
  assert.deepStrictEqual(project.knowledge, [{ name: 'design.md', text: 'Ten levels' }]);
  assert.ok(store.getMemory().includes('Mihai builds Roblox games.'));

  const again = importFile(file, store);
  assert.strictEqual(again.chats, 0);
  assert.strictEqual(again.projects, 0);
  assert.strictEqual(again.memory, false);
  assert.strictEqual(store.listConversations().length, 1);
});

test('a Kite backup restores on another computer without keys', () => {
  const a = new Store(tmp(), fakeCrypt);
  a.addKey('sk-ant-api03-secret-9999');
  a.setMemory('Likes teal.');
  const p = a.createProject({ name: 'Game' });
  const c = a.createConversation({ model: 'claude-opus-5-5', projectId: p.id, role: 'thread' });
  const backup = path.join(tmp(), 'kite-backup.zip');
  writeBackup(a, backup, '0.3.0');
  const zipText = new AdmZip(backup).getEntries().map((e) => e.getData().toString()).join('\n');
  assert.ok(!zipText.includes('sk-ant-api03-secret'));

  const b = new Store(tmp(), fakeCrypt);
  const r = importFile(backup, b);
  assert.strictEqual(r.kind, 'kite');
  assert.strictEqual(r.chats, 1);
  assert.strictEqual(r.projects, 1);
  assert.ok(b.getConversation(c.id));
  assert.ok(b.getMemory().includes('Likes teal.'));
  assert.strictEqual(importFile(backup, b).chats, 0);
});

test('a file that is not an export gives a clear message', () => {
  const f = path.join(tmp(), 'x.json');
  fs.writeFileSync(f, '{"hello":1}');
  assert.throws(() => importFile(f, new Store(tmp(), fakeCrypt)), /Claude export/);
});
