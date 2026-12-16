'use strict';

// The bridge between the window and the app. The window can only do the
// things listed here; it never sees the API key itself.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, ev) => fn(ev));

contextBridge.exposeInMainWorld('kite', {
  init: call('app:init'),
  updateSettings: call('settings:update'),
  setKey: call('key:set'),
  clearKey: call('key:clear'),

  listChats: call('chats:list'),
  getChat: call('chats:get'),
  createChat: call('chats:create'),
  setChatMode: call('chats:setMode'),
  renameChat: call('chats:rename'),
  starChat: call('chats:star'),
  deleteChat: call('chats:delete'),

  send: call('chat:send'),
  stop: call('chat:stop'),
  approve: call('chat:approve'),

  listProjects: call('projects:list'),
  getProject: call('projects:get'),
  createProject: call('projects:create'),
  updateProject: call('projects:update'),
  deleteProject: call('projects:delete'),
  projectChat: call('projects:coordinator'),
  pickFolder: call('dialog:pickFolder'),
  openPath: call('shell:openPath'),

  listSkills: call('skills:list'),
  setSkill: call('skills:set'),
  removeSkill: call('skills:remove'),
  installSkillGitHub: call('skills:installGitHub'),
  installSkillFolder: call('skills:installFolder'),
  installSkillZip: call('skills:installZip'),
  importClaudeCodeSkills: call('skills:importClaudeCode'),
  openSkillsFolder: call('skills:openFolder'),

  listAddons: call('mcp:list'),
  saveAddon: call('mcp:upsert'),
  setAddon: call('mcp:set'),
  removeAddon: call('mcp:remove'),
  importAddons: call('mcp:import'),
  testAddon: call('mcp:test'),

  onChatEvent: on('chat:event'),
  onRenamed: on('chats:renamed'),
  onChatsChanged: on('chats:changed'),
  onSettings: on('settings:changed'),
});
