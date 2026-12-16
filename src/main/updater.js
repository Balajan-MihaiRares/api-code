'use strict';

// Automatic updates. New versions of Kite are published as GitHub releases
// of the project's repository. Kite checks when it starts and every few
// hours, downloads a new version in the background, and installs it the next
// time it is closed (or straight away with "Restart and update").

const pkg = require('../../package.json');

const CHECK_EVERY = 4 * 60 * 60 * 1000; // 4 hours

function publishTarget() {
  const pub = (pkg.build && pkg.build.publish) || {};
  const p = Array.isArray(pub) ? pub[0] : pub;
  return { owner: p.owner, repo: p.repo };
}

class Updater {
  // getToken: returns a GitHub token for a private repository, or null.
  constructor({ app, send, getToken, autoUpdater }) {
    this.app = app;
    this.send = send;
    this.getToken = getToken;
    this.state = { status: 'idle', current: app.getVersion() };
    this.timer = null;
    this.au = autoUpdater || null;
    this.wired = false;
  }

  _set(patch) {
    this.state = { ...this.state, ...patch };
    this.send('update:status', this.state);
  }

  _load() {
    if (this.au) return this.au;
    this.au = require('electron-updater').autoUpdater;
    return this.au;
  }

  _wire() {
    if (this.wired) return;
    this.wired = true;
    const au = this._load();
    au.autoDownload = true;
    au.autoInstallOnAppQuit = true;
    au.on('checking-for-update', () => this._set({ status: 'checking', error: null }));
    au.on('update-available', (info) => this._set({ status: 'downloading', version: info.version, percent: 0 }));
    au.on('update-not-available', () => this._set({ status: 'none', checkedAt: Date.now() }));
    au.on('download-progress', (p) => this._set({ status: 'downloading', percent: Math.round(p.percent || 0) }));
    au.on('update-downloaded', (info) => this._set({ status: 'ready', version: info.version }));
    au.on('error', (err) => this._set({ status: 'error', error: friendly(err) }));
  }

  _feed() {
    const token = this.getToken();
    const { owner, repo } = publishTarget();
    if (!owner || !repo) return;
    const au = this._load();
    au.setFeedURL(token ? { provider: 'github', owner, repo, private: true, token } : { provider: 'github', owner, repo });
  }

  async check() {
    if (!this.app.isPackaged) {
      this._set({ status: 'dev' });
      return this.state;
    }
    if (['checking', 'downloading', 'ready'].includes(this.state.status)) return this.state;
    try {
      this._wire();
      this._feed();
      await this._load().checkForUpdates();
    } catch (err) {
      this._set({ status: 'error', error: friendly(err) });
    }
    return this.state;
  }

  // Start checking by itself (when "Keep Kite up to date" is on).
  start() {
    this.stop();
    setTimeout(() => this.check(), 8000);
    this.timer = setInterval(() => this.check(), CHECK_EVERY);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  install() {
    if (this.state.status !== 'ready') return false;
    // Install quietly and open Kite again afterwards.
    setImmediate(() => this._load().quitAndInstall(true, true));
    return true;
  }
}

function friendly(err) {
  const msg = String((err && err.message) || err || '');
  if (/404|Not Found/i.test(msg)) return "Couldn't find any versions to download yet. If the project is private on GitHub, add a GitHub token below.";
  if (/401|403|Bad credentials/i.test(msg)) return "GitHub refused the request. Check the GitHub token below.";
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::/i.test(msg)) return "Couldn't reach GitHub. Check your internet connection.";
  return `Couldn't check for updates (${msg.split('\n')[0].slice(0, 160)}).`;
}

module.exports = { Updater, publishTarget };
