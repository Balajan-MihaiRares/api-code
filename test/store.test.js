'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/main/store');

const fakeCrypt = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s.split('').reverse().join('')),
  decryptString: (b) => b.toString().split('').reverse().join(''),
};

function tmpStore() {
  return new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'kite-')), fakeCrypt);
}

test('API key is saved encrypted and read back', () => {
  const s = tmpStore();
  assert.strictEqual(s.hasKey(), false);
  s.setKey('  sk-ant-api03-abcdefghijkl1234  ');
  assert.strictEqual(s.getKey(), 'sk-ant-api03-abcdefghijkl1234');
  for (const f of fs.readdirSync(s.keysDir)) assert.ok(!fs.readFileSync(path.join(s.keysDir, f)).toString().includes('sk-ant'));
  assert.ok(!fs.readFileSync(s.keysFile, 'utf8').includes('abcdefghijkl'));
  assert.strictEqual(s.keyHint(), 'sk-ant-…1234');
  s.clearKey();
  assert.strictEqual(s.getKey(), null);
});

test('settings merge with defaults and clamp numbers', () => {
  const s = tmpStore();
  assert.strictEqual(s.getSettings().creditTotal, 100);
  s.updateSettings({ creditTotal: '50', spent: -3, bogus: 1 });
  const st = s.getSettings();
  assert.strictEqual(st.creditTotal, 50);
  assert.strictEqual(st.spent, 0);
  assert.strictEqual(st.bogus, undefined);
  s.addSpend(0.25);
  s.addSpend(0.25);
  assert.strictEqual(s.getSettings().spent, 0.5);
});

test('conversations: create, list, rename, star, delete', () => {
  const s = tmpStore();
  const a = s.createConversation({ model: 'claude-opus-5-5' });
  const b = s.createConversation({ model: 'claude-opus-5-5' });
  b.updatedAt += 10;
  s.saveConversation(b);
  assert.deepStrictEqual(s.listConversations().map((c) => c.id), [b.id, a.id]);
  s.renameConversation(a.id, 'Trip plans');
  s.starConversation(a.id, true);
  assert.strictEqual(s.getConversation(a.id).title, 'Trip plans');
  assert.strictEqual(s.listConversations().find((c) => c.id === a.id).starred, true);
  s.deleteConversation(a.id);
  assert.strictEqual(s.getConversation(a.id), null);
  assert.throws(() => s.getConversation('../evil'));
});

test('several keys, each with its own spend; switching keeps chats and memory', () => {
  const s = tmpStore();
  s.addKey('sk-ant-api03-first-key-aaaa', { label: 'Mine', creditTotal: 100 });
  s.setMemory('Mihai is building a Roblox game.');
  const chat = s.createConversation({ model: 'claude-opus-5-5' });
  s.addSpend(2);
  const second = s.addKey('sk-ant-api03-second-key-bbbb', { label: 'Friend', creditTotal: 50 });
  assert.strictEqual(s.getKey(), 'sk-ant-api03-second-key-bbbb');
  assert.strictEqual(s.getSettings().spent, 0);
  assert.strictEqual(s.getSettings().creditTotal, 50);
  s.addSpend(1);
  const first = s.listKeys().find((k) => k.label === 'Mine');
  s.setActiveKey(first.id);
  assert.strictEqual(s.getKey(), 'sk-ant-api03-first-key-aaaa');
  assert.strictEqual(s.getSettings().spent, 2);
  assert.strictEqual(s.listKeys().find((k) => k.id === second.id).spent, 1);
  assert.strictEqual(s.getMemory(), 'Mihai is building a Roblox game.');
  assert.ok(s.getConversation(chat.id));
  // Adding the same key again just switches to it.
  s.addKey('sk-ant-api03-second-key-bbbb');
  assert.strictEqual(s.listKeys().length, 2);
  assert.strictEqual(s.keyHint(), 'sk-ant-…bbbb');
  s.removeKey(second.id);
  assert.strictEqual(s.getKey(), 'sk-ant-api03-first-key-aaaa');
});

test('a key saved by an older version is moved over with its spend', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-'));
  fs.writeFileSync(path.join(dir, 'key.bin'), fakeCrypt.encryptString('sk-ant-api03-old-key-1234'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ creditTotal: 80, spent: 12.5, name: 'Mihai' }));
  const s = new Store(dir, fakeCrypt);
  assert.strictEqual(s.getKey(), 'sk-ant-api03-old-key-1234');
  assert.strictEqual(s.getSettings().spent, 12.5);
  assert.strictEqual(s.getSettings().creditTotal, 80);
  assert.strictEqual(s.getSettings().name, 'Mihai');
  assert.ok(!fs.existsSync(path.join(dir, 'key.bin')));
});

test('chat folders and project files', () => {
  const s = tmpStore();
  const c = s.createConversation({ model: 'claude-opus-5-5', folder: '/tmp/work' });
  assert.strictEqual(s.getConversation(c.id).folder, '/tmp/work');
  s.setConversationFolder(c.id, null);
  assert.strictEqual(s.getConversation(c.id).folder, null);
  const p = s.createProject({ name: 'Game', knowledge: [{ name: 'notes.md', text: 'hello' }, { bad: 1 }] });
  assert.deepStrictEqual(s.getProject(p.id).knowledge, [{ name: 'notes.md', text: 'hello' }]);
});

test('a key from another provider keeps its API address and models', () => {
  const s = tmpStore();
  s.addKey('sk-vabcdef123456', { label: 'Venus', baseURL: 'https://api.example.dev', models: ['claude-opus-5-5', 'claude-sonnet-4-5'] });
  const info = s.activeKeyInfo();
  assert.strictEqual(info.secret, 'sk-vabcdef123456');
  assert.strictEqual(info.baseURL, 'https://api.example.dev');
  assert.deepStrictEqual(info.models, ['claude-opus-5-5', 'claude-sonnet-4-5']);
  s.addKey('sk-ant-api03-normal-key-1', {});
  assert.strictEqual(s.activeKeyInfo().baseURL, null);
});
