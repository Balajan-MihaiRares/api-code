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
  assert.ok(!fs.readFileSync(s.keyFile).toString().includes('sk-ant'));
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
