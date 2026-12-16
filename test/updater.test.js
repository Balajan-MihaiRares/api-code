'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Updater, publishTarget } = require('../src/main/updater');

function fakeUpdater() {
  const au = new EventEmitter();
  au.feeds = [];
  au.setFeedURL = (f) => au.feeds.push(f);
  au.checkForUpdates = async () => {
    au.emit('checking-for-update');
    au.emit('update-available', { version: '0.4.0' });
    au.emit('download-progress', { percent: 50.4 });
    au.emit('update-downloaded', { version: '0.4.0' });
  };
  au.installed = false;
  au.quitAndInstall = () => (au.installed = true);
  return au;
}

test('publishes to the project repository on GitHub', () => {
  assert.deepStrictEqual(publishTarget(), { owner: 'Balajan-MihaiRares', repo: 'api-code' });
});

test('checks, downloads and installs a new version, with a token when one is saved', async () => {
  const au = fakeUpdater();
  const sent = [];
  const u = new Updater({ app: { isPackaged: true, getVersion: () => '0.3.0' }, send: (c, s) => sent.push(s.status), getToken: () => 'ghp_x', autoUpdater: au });
  assert.strictEqual(u.install(), false); // nothing downloaded yet
  await u.check();
  assert.strictEqual(u.state.status, 'ready');
  assert.strictEqual(u.state.version, '0.4.0');
  assert.deepStrictEqual(sent, ['checking', 'downloading', 'downloading', 'ready']);
  assert.strictEqual(au.feeds[0].private, true);
  assert.strictEqual(au.feeds[0].token, 'ghp_x');
  assert.strictEqual(u.install(), true);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(au.installed, true);
});

test('explains errors in plain words, and does nothing when not installed', async () => {
  const au = fakeUpdater();
  au.checkForUpdates = async () => au.emit('error', new Error('HttpError: 404 Not Found'));
  const u = new Updater({ app: { isPackaged: true, getVersion: () => '0.3.0' }, send: () => {}, getToken: () => null, autoUpdater: au });
  await u.check();
  assert.strictEqual(u.state.status, 'error');
  assert.match(u.state.error, /private on GitHub/);
  assert.strictEqual(au.feeds[0].private, undefined);
  const dev = new Updater({ app: { isPackaged: false, getVersion: () => '0.3.0' }, send: () => {}, getToken: () => null, autoUpdater: au });
  assert.strictEqual((await dev.check()).status, 'dev');
});
