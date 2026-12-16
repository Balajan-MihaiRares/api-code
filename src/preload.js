'use strict';

// The bridge between the window and the app. The window can only do the
// things listed here; it never sees the API key itself.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kite', {
  init: () => ipcRenderer.invoke('app:init'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  setKey: (key) => ipcRenderer.invoke('key:set', key),
  clearKey: () => ipcRenderer.invoke('key:clear'),

  listChats: () => ipcRenderer.invoke('chats:list'),
  getChat: (id) => ipcRenderer.invoke('chats:get', id),
  createChat: (opts) => ipcRenderer.invoke('chats:create', opts),
  renameChat: (id, title) => ipcRenderer.invoke('chats:rename', id, title),
  starChat: (id, starred) => ipcRenderer.invoke('chats:star', id, starred),
  deleteChat: (id) => ipcRenderer.invoke('chats:delete', id),

  send: (payload) => ipcRenderer.invoke('chat:send', payload),
  stop: (id) => ipcRenderer.invoke('chat:stop', id),

  onChatEvent: (fn) => ipcRenderer.on('chat:event', (_e, ev) => fn(ev)),
  onRenamed: (fn) => ipcRenderer.on('chats:renamed', (_e, ev) => fn(ev)),
});
