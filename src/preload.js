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
  useKey: call('keys:use'),
  removeKey: call('keys:remove'),
  updateKey: call('keys:update'),

  getMemory: call('memory:get'),
  setMemory: call('memory:set'),

  importData: call('data:import'),
  backupData: call('data:backup'),
  openDataFolder: call('data:openFolder'),

  checkUpdate: call('update:check'),
  installUpdate: call('update:install'),
  setUpdateToken: call('update:setToken'),

  listChats: call('chats:list'),
  getChat: call('chats:get'),
  createChat: call('chats:create'),
  setChatMode: call('chats:setMode'),
  setChatFolder: call('chats:setFolder'),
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
  addProjectFiles: call('projects:addFiles'),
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
  importAddonText: call('mcp:importText'),
  testAddon: call('mcp:test'),

  onChatEvent: on('chat:event'),
  onRenamed: on('chats:renamed'),
  onChatsChanged: on('chats:changed'),
  onSettings: on('settings:changed'),
  onMemory: on('memory:changed'),
  onUpdate: on('update:status'),
});
