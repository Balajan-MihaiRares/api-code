'use strict';

// Bringing chats into Kite, and backing Kite up.
//
// 1. Your Claude account export: on claude.ai, Settings > Privacy > Export
//    data. Claude emails a .zip with conversations.json, projects.json and
//    memories.json. Kite turns those into chats, projects (with their
//    instructions and files) and memory.
// 2. A Kite backup (.zip made by "Back up my chats"), for moving to another
//    computer. API keys are never put in a backup.
//
// Importing never overwrites anything: a chat or project that was already
// imported is skipped.

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const BACKUP_MARK = 'kite-backup.json';

// ---------- reading the file ----------

function readExport(file) {
  const out = { conversations: null, projects: null, memories: null, kite: null };
  if (/\.json$/i.test(file)) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(data) && data.some((c) => c && Array.isArray(c.chat_messages))) out.conversations = data;
    else if (Array.isArray(data) && data.some((p) => p && 'prompt_template' in p)) out.projects = data;
    else if (Array.isArray(data) && data.some((m) => m && ('conversations_memory' in m || 'project_memories' in m))) out.memories = data;
    else throw new Error("This file doesn't look like a Claude export. Choose the .zip that Claude emailed you, or its conversations.json.");
    return out;
  }
  const zip = new AdmZip(file);
  const entries = zip.getEntries().filter((e) => !e.isDirectory);
  const byName = (name) => entries.find((e) => path.posix.basename(e.entryName) === name);
  const json = (e) => JSON.parse(e.getData().toString('utf8'));

  const mark = byName(BACKUP_MARK);
  if (mark) {
    out.kite = { info: json(mark), conversations: [], projects: [], memory: '' };
    for (const e of entries) {
      const name = e.entryName.replace(/\\/g, '/');
      if (/^conversations\/[^/]+\.json$/.test(name)) out.kite.conversations.push(json(e));
      else if (/^projects\/[^/]+\.json$/.test(name)) out.kite.projects.push(json(e));
      else if (name === 'memory.md') out.kite.memory = e.getData().toString('utf8');
    }
    return out;
  }
  const c = byName('conversations.json');
  const p = byName('projects.json');
  const m = byName('memories.json');
  if (c) out.conversations = json(c);
  if (p) out.projects = json(p);
  if (m) out.memories = json(m);
  if (!c && !p && !m) throw new Error("This .zip doesn't look like a Claude export or a Kite backup.");
  return out;
}

// ---------- Claude account export -> Kite ----------

function stamp(s, fallback) {
  const t = Date.parse(s || '');
  return Number.isFinite(t) ? t : fallback;
}

function messageText(m) {
  let text = '';
  if (Array.isArray(m.content) && m.content.length) {
    text = m.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n\n');
  }
  if (!text.trim() && typeof m.text === 'string') text = m.text;
  return text.trim();
}

// One claude.ai conversation as a Kite chat (text only; the export has no
// pictures or files, only the text read from attached documents).
function convertConversation(c, { model, projectId }) {
  const now = Date.now();
  const messages = [];
  for (const m of Array.isArray(c.chat_messages) ? c.chat_messages : []) {
    const role = m.sender === 'human' ? 'user' : m.sender === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    let text = messageText(m);
    const at = stamp(m.created_at, now);
    const attachments = [];
    const extra = [];
    if (role === 'user') {
      for (const a of Array.isArray(m.attachments) ? m.attachments : []) {
        const name = a.file_name || 'attachment';
        attachments.push({ name, kind: 'text' });
        if (a.extracted_content) extra.push(`Attached file "${name}":\n\n${a.extracted_content}`);
      }
      for (const f of Array.isArray(m.files) ? m.files : []) {
        const name = f.file_name || 'file';
        attachments.push({ name, kind: 'image' });
        extra.push(`(A file called "${name}" was attached here; it was not included in the export.)`);
      }
    }
    if (!text && !extra.length) continue;
    const last = messages[messages.length - 1];
    if (last && last.role === role) {
      // Two in a row from the same side (for example a retried answer): join them.
      if (role === 'user') {
        last.content.splice(last.content.length - 1, 0, ...extra.map((t) => ({ type: 'text', text: t })));
        last.content[last.content.length - 1].text += `\n\n${text}`;
        last.text = `${last.text}\n\n${text}`.trim();
        last.attachments.push(...attachments);
      } else {
        last.content[0].text += `\n\n${text}`;
      }
      continue;
    }
    if (role === 'user') {
      const content = extra.map((t) => ({ type: 'text', text: t }));
      content.push({ type: 'text', text: text || '(see attached)' });
      messages.push({ role, content, text, attachments, at });
    } else {
      messages.push({ role, content: [{ type: 'text', text }], model: 'imported', cost: 0, at });
    }
  }
  if (!messages.length) return null;
  if (messages[0].role !== 'user') {
    messages.unshift({ role: 'user', content: [{ type: 'text', text: '(The start of this chat was not in the export.)' }], text: '', attachments: [], at: messages[0].at });
  }
  const created = stamp(c.created_at, now);
  return {
    title: String(c.name || '').trim().slice(0, 120) || 'Imported chat',
    createdAt: created,
    updatedAt: stamp(c.updated_at, created),
    model,
    messages,
    cost: 0,
    projectId: projectId || null,
    role: projectId ? 'thread' : 'chat',
    mode: 'chat',
    folder: null,
    imported: 'claude.ai',
    sourceId: `claude:${c.uuid || created}`,
  };
}

function projectKnowledge(p) {
  const out = [];
  for (const d of Array.isArray(p.docs) ? p.docs : []) {
    const text = typeof d.content === 'string' ? d.content : '';
    if (text.trim()) out.push({ name: d.filename || d.file_name || 'document.txt', text });
  }
  return out;
}

function memoryStrings(memories) {
  const first = Array.isArray(memories) ? memories[0] : memories;
  if (!first || typeof first !== 'object') return { general: '', projects: {} };
  const general = typeof first.conversations_memory === 'string' ? first.conversations_memory.trim() : '';
  const projects = {};
  if (first.project_memories && typeof first.project_memories === 'object') {
    for (const [uuid, text] of Object.entries(first.project_memories)) if (typeof text === 'string' && text.trim()) projects[uuid] = text.trim();
  }
  return { general, projects };
}

function appendMemory(current, heading, text) {
  if (!text || current.includes(text)) return current;
  return `${current.trim()}\n\n## ${heading}\n${text}`.trim();
}

// ---------- the import itself ----------

function importFile(file, store) {
  const data = readExport(file);
  const report = { chats: 0, projects: 0, memory: false, skipped: 0, kind: data.kite ? 'kite' : 'claude' };
  const settings = store.getSettings();
  const knownChats = new Set();
  const knownIds = new Set();
  for (const c of store.listConversations()) {
    knownIds.add(c.id);
    if (c.sourceId) knownChats.add(c.sourceId);
  }
  const knownProjects = new Map(); // sourceId -> project id
  const projectIds = new Set();
  for (const p of store.listProjects()) {
    projectIds.add(p.id);
    if (p.sourceId) knownProjects.set(p.sourceId, p.id);
  }

  if (data.kite) {
    for (const p of data.kite.projects) {
      if (!p || !p.id || projectIds.has(p.id)) {
        report.skipped++;
        continue;
      }
      store._writeJSON(store._projectFile(p.id), p);
      report.projects++;
    }
    for (const c of data.kite.conversations) {
      if (!c || !c.id || knownIds.has(c.id) || !Array.isArray(c.messages)) {
        report.skipped++;
        continue;
      }
      store.saveConversation(c);
      report.chats++;
    }
    const mem = (data.kite.memory || '').trim();
    if (mem) {
      const next = appendMemory(store.getMemory(), 'From a Kite backup', mem);
      if (next !== store.getMemory().trim()) {
        store.setMemory(next);
        report.memory = true;
      }
    }
    return report;
  }

  // Projects first, so chats can be put in them.
  const mems = memoryStrings(data.memories);
  const projectByUuid = new Map();
  for (const p of Array.isArray(data.projects) ? data.projects : []) {
    if (!p || p.is_starter_project) continue;
    const sourceId = `claude:${p.uuid}`;
    if (knownProjects.has(sourceId)) {
      projectByUuid.set(p.uuid, knownProjects.get(sourceId));
      report.skipped++;
      continue;
    }
    const instructions = [p.description && p.description.trim() ? `About this project: ${p.description.trim()}` : '', (p.prompt_template || '').trim()]
      .filter(Boolean)
      .join('\n\n');
    const created = store.createProject({
      name: p.name || 'Imported project',
      instructions,
      memory: mems.projects[p.uuid] || '',
      knowledge: projectKnowledge(p),
      sourceId,
    });
    projectByUuid.set(p.uuid, created.id);
    report.projects++;
  }

  for (const c of Array.isArray(data.conversations) ? data.conversations : []) {
    if (!c) continue;
    const sourceId = `claude:${c.uuid}`;
    if (knownChats.has(sourceId)) {
      report.skipped++;
      continue;
    }
    const projUuid = c.project_uuid || (c.project && c.project.uuid);
    const convo = convertConversation(c, { model: settings.model, projectId: projUuid ? projectByUuid.get(projUuid) : null });
    if (!convo) continue;
    const created = store.createConversation({ model: convo.model });
    store.saveConversation({ ...convo, id: created.id });
    knownChats.add(sourceId);
    report.chats++;
  }

  if (mems.general) {
    const current = store.getMemory();
    const next = appendMemory(current, 'Imported from my Claude account', mems.general);
    if (next !== current.trim()) {
      store.setMemory(next);
      report.memory = true;
    }
  }
  return report;
}

// ---------- backup ----------

function writeBackup(store, file, version) {
  const zip = new AdmZip();
  zip.addFile(BACKUP_MARK, Buffer.from(JSON.stringify({ app: 'Kite', version, exportedAt: new Date().toISOString() }, null, 2)));
  for (const f of fs.readdirSync(store.chatDir)) if (f.endsWith('.json')) zip.addLocalFile(path.join(store.chatDir, f), 'conversations');
  for (const f of fs.readdirSync(store.projectDir)) if (f.endsWith('.json')) zip.addLocalFile(path.join(store.projectDir, f), 'projects');
  zip.addFile('memory.md', Buffer.from(store.getMemory()));
  zip.writeZip(file);
}

module.exports = { importFile, writeBackup, readExport, convertConversation, memoryStrings };
