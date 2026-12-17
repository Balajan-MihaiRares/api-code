'use strict';

/* global marked, DOMPurify */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
  settings: null,
  hasKey: false,
  keyHint: null,
  models: [],
  efforts: [],
  chats: [], // [{id, title, updatedAt, starred, projectId, role, mode}]
  projects: [], // [{id, name, updatedAt, folder}]
  openProjects: new Set(), // project ids expanded in the sidebar
  skills: [],
  currentId: null, // null = a new, unsaved chat
  current: null, // full conversation object
  draftProjectId: null, // project of the new, unsaved thread
  draftMode: 'chat', // mode of the new, unsaved chat
  draftFolder: undefined, // folder of the new, unsaved chat (undefined = the default)
  keys: [], // saved API keys (label, hint, spend; never the key itself)
  update: null, // state of automatic updates
  live: new Map(), // conversationId -> live task state while working
  attachments: [],
  search: '',
};

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

marked.setOptions({ gfm: true, breaks: false });

function renderMarkdown(text) {
  const html = DOMPurify.sanitize(marked.parse(text || ''), { ADD_ATTR: ['target'] });
  const wrap = document.createElement('div');
  wrap.innerHTML = html;
  wrap.querySelectorAll('a[href]').forEach((a) => a.setAttribute('target', '_blank'));
  wrap.querySelectorAll('pre').forEach((pre) => {
    const btn = el('button', 'copy-code', 'Copy');
    btn.type = 'button';
    btn.addEventListener('click', () => {
      navigator.clipboard.writeText(pre.querySelector('code')?.innerText ?? pre.innerText);
      btn.textContent = 'Copied';
      setTimeout(() => (btn.textContent = 'Copy'), 1200);
    });
    pre.appendChild(btn);
  });
  return wrap;
}

function money(n) {
  if (n > 0 && n < 0.01) return '<$0.01';
  return `$${(n || 0).toFixed(2)}`;
}

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3200);
}

// Plain-words label for a tool step (mirrors describeTool in agent.js).
function describeTool(name, input = {}) {
  switch (name) {
    case 'list_files': return `Looking at files in ${!input.path || input.path === '.' ? 'the folder' : input.path}`;
    case 'read_file': return `Reading ${input.path || 'a file'}`;
    case 'search_files': return `Searching files for "${input.pattern || ''}"`;
    case 'write_file': return `Writing ${input.path || 'a file'}`;
    case 'edit_file': return `Editing ${input.path || 'a file'}`;
    case 'run_command': return `Running: ${input.command || 'a command'}`;
    case 'read_memory': return 'Reading memory';
    case 'remember': return `Remembering: ${input.note || ''}`;
    case 'update_memory': return 'Updating memory';
    case 'read_project_memory': return 'Reading project memory';
    case 'update_project_memory': return 'Updating project memory';
    case 'load_skill': return `Loading the ${input.name || ''} skill`;
    case 'read_skill_file': return `Reading ${input.path || ''} from the ${input.name || ''} skill`;
    case 'start_thread': return `Starting a thread: ${input.title || ''}`;
    case 'list_threads': return 'Checking the threads';
    case 'read_thread': return 'Reading a thread';
    case 'web_search': return `Searching the web: ${input.query || ''}`;
    case 'web_fetch': return `Reading ${input.url || 'a web page'}`;
    default: return `Using ${name.replace(/__/, ': ').replace(/_/g, ' ')}`;
  }
}

function toolIcon(name) {
  if (name === 'web_search' || name === 'web_fetch') return '🌐';
  if (name === 'run_command') return '›_';
  if (name === 'write_file' || name === 'edit_file') return '✎';
  if (name.includes('skill')) return '★';
  if (name.includes('memory') || name === 'remember') return '🧠';
  if (name.includes('thread')) return '⇄';
  if (name.includes('__')) return '🧩';
  return '📄';
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const pref = state.settings.theme;
  const dark = pref === 'dark' || (pref === 'system' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelectorAll('#themeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.theme === pref));
  const size = state.settings.textSize || 'normal';
  document.documentElement.dataset.size = size;
  document.querySelectorAll('#sizeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.size === size));
}
darkQuery.addEventListener('change', () => state.settings && applyTheme());

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

function renderSidebar() {
  const q = state.search.trim().toLowerCase();
  const match = (c) => !q || (c.title || '').toLowerCase().includes(q);
  const plain = state.chats.filter((c) => !c.projectId && match(c));
  const starred = plain.filter((c) => c.starred);
  const recent = plain.filter((c) => !c.starred);

  const fill = (ul, items) => {
    ul.replaceChildren();
    for (const c of items) ul.appendChild(chatItem(c));
  };
  fill($('starredList'), starred);
  fill($('recentList'), recent);
  $('starredSection').hidden = starred.length === 0;
  $('noChats').hidden = recent.length > 0;
  $('noChats').textContent = q ? 'No chats match.' : 'Your chats will show up here.';

  const pl = $('projectList');
  pl.replaceChildren();
  for (const p of state.projects) {
    const threads = state.chats.filter((c) => c.projectId === p.id && c.role !== 'coordinator' && match(c));
    if (q && !threads.length && !p.name.toLowerCase().includes(q)) continue;
    pl.appendChild(projectItem(p, threads));
  }
  $('noProjects').hidden = state.projects.length > 0;
}

function projectItem(p, threads) {
  const wrap = el('li');
  const open = state.openProjects.has(p.id) || (state.current && state.current.projectId === p.id) || state.draftProjectId === p.id;
  const row = el('div', 'chat-item project-item' + (open ? ' open' : ''));
  row.appendChild(el('span', 'caret', '▶'));
  row.appendChild(el('span', 'label', p.name));
  const plus = el('button', 'icon-btn dots', '+');
  plus.type = 'button';
  plus.title = 'New thread';
  plus.addEventListener('click', (e) => {
    e.stopPropagation();
    newThread(p.id);
  });
  row.appendChild(plus);
  const dots = el('button', 'icon-btn dots', '⋯');
  dots.type = 'button';
  dots.title = 'Project options';
  dots.addEventListener('click', (e) => {
    e.stopPropagation();
    openProjectMenu(p, dots);
  });
  row.appendChild(dots);
  row.addEventListener('click', () => {
    if (open) {
      state.openProjects.delete(p.id);
      if (state.current && state.current.projectId === p.id) newChat();
      else renderSidebar();
    } else {
      state.openProjects.add(p.id);
      openProjectChat(p.id);
    }
  });
  wrap.appendChild(row);
  if (open) {
    const kids = el('ul', 'project-children');
    const coord = state.chats.find((c) => c.projectId === p.id && c.role === 'coordinator');
    const pc = el('li', 'chat-item' + (coord && coord.id === state.currentId ? ' active' : ''));
    if (coord && state.live.has(coord.id)) pc.appendChild(el('span', 'busy-dot'));
    pc.appendChild(el('span', 'label', '💬 Project chat'));
    pc.addEventListener('click', () => openProjectChat(p.id));
    kids.appendChild(pc);
    for (const t of threads) kids.appendChild(chatItem(t));
    if (state.draftProjectId === p.id && !state.currentId) {
      const d = el('li', 'chat-item active new-thread');
      d.appendChild(el('span', 'label', 'New thread'));
      kids.appendChild(d);
    }
    wrap.appendChild(kids);
  }
  return wrap;
}

function chatItem(c) {
  const li = el('li', 'chat-item' + (c.id === state.currentId ? ' active' : ''));
  li.title = c.title;
  const live = state.live.get(c.id);
  if (live && live.approvals.length) li.appendChild(el('span', 'needs'));
  else if (live) li.appendChild(el('span', 'busy-dot'));
  li.appendChild(el('span', 'label', c.title || 'New chat'));
  const dots = el('button', 'icon-btn dots', '⋯');
  dots.type = 'button';
  dots.title = 'More';
  dots.addEventListener('click', (e) => {
    e.stopPropagation();
    openChatMenu(c, dots);
  });
  li.appendChild(dots);
  li.addEventListener('click', () => openChat(c.id));
  return li;
}

let openMenuEl = null;
function closeMenus() {
  if (openMenuEl) openMenuEl.remove();
  openMenuEl = null;
  $('modelMenu').hidden = true;
  $('effortMenu').hidden = true;
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu') && !e.target.closest('.picker-btn') && !e.target.closest('.dots') && !e.target.closest('.folder-chip')) closeMenus();
});

function popupMenu(anchor, items) {
  closeMenus();
  const menu = el('div', 'menu');
  for (const [label, fn, cls] of items) {
    const b = el('button', cls || '', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      closeMenus();
      fn();
    });
    menu.appendChild(b);
  }
  const r = anchor.getBoundingClientRect();
  menu.style.position = 'fixed';
  menu.style.left = `${Math.min(r.left, window.innerWidth - 260)}px`;
  // Open upwards when there is no room below (for example in the message box).
  if (r.bottom > window.innerHeight - 200) menu.style.bottom = `${window.innerHeight - r.top + 4}px`;
  else menu.style.top = `${r.bottom + 4}px`;
  document.body.appendChild(menu);
  openMenuEl = menu;
}

function openChatMenu(c, anchor) {
  const items = [];
  if (!c.projectId) {
    items.push([c.starred ? 'Unstar' : 'Star', async () => {
      await window.kite.starChat(c.id, !c.starred);
      await refreshChats();
    }]);
  }
  items.push(['Rename', () => (state.currentId !== c.id ? openChat(c.id).then(startRename) : startRename())]);
  items.push(['Delete', () => confirmAction(`Delete "${c.title}"? This can't be undone.`, 'Delete', async () => {
    await window.kite.deleteChat(c.id);
    state.live.delete(c.id);
    if (state.currentId === c.id) newChat();
    await refreshChats();
  }), 'danger']);
  popupMenu(anchor, items);
}

function openProjectMenu(p, anchor) {
  popupMenu(anchor, [
    ['New thread', () => newThread(p.id)],
    ['Project chat', () => openProjectChat(p.id)],
    ['Settings, instructions and memory', () => openProjectDialog(p.id)],
    ...(p.folder ? [['Open folder', () => window.kite.openPath(p.folder)]] : []),
  ]);
}

function confirmAction(text, okLabel, fn) {
  $('confirmText').textContent = text;
  $('confirmOk').textContent = okLabel;
  const dlg = $('confirmDialog');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => dlg.returnValue === 'ok' && fn(), { once: true });
}

async function refreshChats() {
  state.chats = await window.kite.listChats();
  renderSidebar();
}

async function refreshProjects() {
  state.projects = await window.kite.listProjects();
  renderSidebar();
}

// ---------------------------------------------------------------------------
// Opening chats, threads and projects
// ---------------------------------------------------------------------------

function newChat() {
  state.currentId = null;
  state.current = null;
  state.draftProjectId = null;
  state.draftMode = 'chat';
  state.draftFolder = undefined;
  renderAll();
  $('input').focus();
}

function newThread(projectId) {
  state.currentId = null;
  state.current = null;
  state.draftProjectId = projectId;
  state.draftMode = 'agent';
  state.draftFolder = undefined;
  state.openProjects.add(projectId);
  renderAll();
  $('input').focus();
}

async function openChat(id) {
  const c = await window.kite.getChat(id);
  if (!c) {
    await refreshChats();
    return;
  }
  state.currentId = id;
  state.current = c;
  state.draftProjectId = null;
  if (c.projectId) state.openProjects.add(c.projectId);
  renderAll();
  scrollToBottom(true);
  $('input').focus();
}

async function openProjectChat(projectId) {
  const c = await window.kite.projectChat(projectId);
  await refreshChats();
  await openChat(c.id);
}

function projectOf(c) {
  const pid = c ? c.projectId : state.draftProjectId;
  return pid ? state.projects.find((p) => p.id === pid) : null;
}

function currentMode() {
  if (state.current) return state.current.role === 'coordinator' ? 'agent' : state.current.mode || 'chat';
  return state.draftMode;
}

function renderAll() {
  renderSidebar();
  renderThread();
  renderTopbar();
  renderComposerState();
}

function renderTopbar() {
  const c = state.current;
  const p = projectOf(c);
  $('projectCrumb').hidden = !p;
  $('crumbSep').hidden = !p;
  if (p) $('projectCrumb').textContent = p.name;
  const t = $('chatTitle');
  t.hidden = !c && !p;
  t.textContent = c ? c.title || 'New chat' : 'New thread';
  t.disabled = !c || c.role === 'coordinator';
  const cost = $('chatCost');
  cost.hidden = !c || !(c.cost > 0);
  if (c) cost.textContent = `This chat: ${money(c.cost)}`;
  $('folderBtn').hidden = !currentFolder();
  $('folderBtn').title = currentFolder() ? `Open ${currentFolder()}` : '';
}

// The folder the open chat works in: its own, or else its project's.
function currentFolder() {
  const c = state.current;
  const p = projectOf(c);
  if (c) return c.folder || (p && p.folder) || null;
  if (state.draftFolder !== undefined) return state.draftFolder || (p && p.folder) || null;
  return (p && p.folder) || (!p && state.settings.defaultFolder) || null;
}

function folderName(f) {
  return f.split(/[\\/]/).filter(Boolean).pop() || f;
}

function renderFolderChip() {
  const show = currentMode() === 'agent';
  $('folderPicker').hidden = !show;
  if (!show) return;
  const f = currentFolder();
  $('folderChipText').textContent = f ? folderName(f) : 'Choose folder';
  $('folderChip').classList.toggle('empty', !f);
  $('folderChip').title = f ? `Claude works in ${f}` : 'Choose a folder Claude can read and change files in';
}

async function setFolder(folder) {
  if (state.current) {
    state.current = (await window.kite.setChatFolder(state.current.id, folder)) || state.current;
  } else state.draftFolder = folder;
  renderTopbar();
  renderFolderChip();
}

$('folderChip').addEventListener('click', async () => {
  const f = currentFolder();
  const p = projectOf(state.current);
  const own = state.current ? state.current.folder : state.draftFolder;
  const pick = async () => {
    const chosen = await window.kite.pickFolder();
    if (chosen) setFolder(chosen);
  };
  if (!f) return pick();
  const items = [
    ['Open folder', () => window.kite.openPath(f)],
    ['Choose another folder…', pick],
  ];
  if (own && p && p.folder) items.push([`Use the project folder (${folderName(p.folder)})`, () => setFolder(null)]);
  else if (!p) items.push(['No folder for this chat', () => setFolder(state.current ? null : '')]);
  popupMenu($('folderChip'), items);
});

$('projectCrumb').addEventListener('click', () => {
  const p = projectOf(state.current);
  if (p) openProjectDialog(p.id);
});
$('folderBtn').addEventListener('click', () => {
  const f = currentFolder();
  if (f) window.kite.openPath(f);
});

function startRename() {
  const c = state.current;
  if (!c || c.role === 'coordinator') return;
  const t = $('chatTitle');
  const input = el('input', 'chat-title-input');
  input.value = c.title;
  t.hidden = true;
  t.after(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    input.remove();
    if (save && input.value.trim() && input.value.trim() !== c.title) {
      const updated = await window.kite.renameChat(c.id, input.value.trim());
      if (updated && state.current && state.current.id === c.id) state.current.title = updated.title;
      await refreshChats();
    }
    renderTopbar();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

function scrollToBottom(force) {
  const t = $('thread');
  const near = t.scrollHeight - t.scrollTop - t.clientHeight < 160;
  if (force || near) t.scrollTop = t.scrollHeight;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  return (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

function modelName(id) {
  if (id === 'imported') return 'Imported from Claude';
  const m = state.models.find((x) => id && id.startsWith(x.id));
  return m ? m.name : id || '';
}

const isRealUser = (m) => m.role === 'user' && m.kind !== 'tool_results';

function userMessageEl(m) {
  const row = el('div', 'msg user');
  const bubble = el('div', 'bubble');
  if (m.attachments && m.attachments.length) {
    const files = el('div', 'files');
    for (const a of m.attachments) files.appendChild(el('span', 'file-chip', `${a.kind === 'image' ? '🖼' : '📄'} ${a.name}`));
    bubble.appendChild(files);
  }
  bubble.appendChild(document.createTextNode(m.text != null ? m.text : textOf(m.content)));
  row.appendChild(bubble);
  return row;
}

function thinkingEl(text, open) {
  const d = el('details', 'thinking');
  if (open) d.open = true;
  d.appendChild(el('summary', '', open ? 'Thinking…' : 'Thought process'));
  d.appendChild(el('div', 'thinking-text', text));
  return d;
}

function resultText(result) {
  if (!result) return '';
  const c = result.content;
  if (typeof c === 'string') return c;
  return (c || []).map((b) => (b.type === 'text' ? b.text : `[${b.type}]`)).join('\n');
}

function stepEl({ id, name, input, result, status }) {
  const d = el('details', `step ${status}`);
  d.dataset.key = id;
  const s = el('summary');
  const icon = el('span', 'step-icon');
  if (status === 'running') icon.appendChild(el('span', 'spinner'));
  else icon.textContent = status === 'error' ? '✕' : toolIcon(name);
  s.appendChild(icon);
  s.appendChild(el('span', 'step-label', describeTool(name, input)));
  s.appendChild(el('span', 'step-state', status === 'running' ? 'working…' : status === 'waiting' ? 'needs your OK' : status === 'error' ? 'failed' : ''));
  d.appendChild(s);
  const body = el('div', 'step-body');
  if (input && Object.keys(input).length) {
    body.appendChild(el('h4', '', 'Input'));
    body.appendChild(el('pre', '', JSON.stringify(input, null, 2).slice(0, 6000)));
  }
  if (result !== undefined) {
    body.appendChild(el('h4', '', result && result.is_error ? 'Problem' : 'Result'));
    body.appendChild(el('pre', '', resultText(result).slice(0, 8000) || '(nothing)'));
  }
  d.appendChild(body);
  return d;
}

function webResultEl(serverUse, resultBlock) {
  const name = serverUse.name;
  const status = !resultBlock ? 'running' : resultBlock.content && resultBlock.content.error_code ? 'error' : 'done';
  const d = el('details', `step ${status}`);
  d.dataset.key = serverUse.id;
  const s = el('summary');
  const icon = el('span', 'step-icon');
  if (status === 'running') icon.appendChild(el('span', 'spinner'));
  else icon.textContent = '🌐';
  s.appendChild(icon);
  s.appendChild(el('span', 'step-label', describeTool(name, serverUse.input || {})));
  d.appendChild(s);
  const body = el('div', 'step-body');
  if (resultBlock) {
    const links = el('div', 'links');
    if (Array.isArray(resultBlock.content)) {
      for (const r of resultBlock.content) {
        if (r.type !== 'web_search_result') continue;
        const a = el('a', '', r.title || r.url);
        a.href = r.url;
        a.target = '_blank';
        links.appendChild(a);
      }
    } else if (resultBlock.content && resultBlock.content.error_code) {
      body.appendChild(el('pre', '', `Error: ${resultBlock.content.error_code}`));
    } else if (resultBlock.content && resultBlock.content.url) {
      const a = el('a', '', resultBlock.content.url);
      a.href = resultBlock.content.url;
      a.target = '_blank';
      links.appendChild(a);
    }
    body.appendChild(links);
  }
  d.appendChild(body);
  return d;
}

// Render one Claude "turn": every assistant message and tool result between
// two messages from the person.
function turnEl(msgs, live) {
  const row = el('div', 'msg assistant');
  const results = new Map();
  const serverResults = new Map();
  for (const m of msgs) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type === 'tool_result') results.set(b.tool_use_id, b);
      if (b.type === 'web_search_tool_result' || b.type === 'web_fetch_tool_result') serverResults.set(b.tool_use_id, b);
    }
  }
  let steps = null;
  const addStep = (node) => {
    if (!steps) {
      steps = el('div', 'steps');
      row.appendChild(steps);
    }
    steps.appendChild(node);
  };
  let fullText = '';
  let cost = 0;
  const models = new Set();
  let last = null;

  for (const m of msgs) {
    if (m.role !== 'assistant') continue;
    last = m;
    cost += m.cost || 0;
    if (m.model) models.add(modelName(m.model));
    const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }];
    for (const b of blocks) {
      if (b.type === 'thinking' && b.thinking) {
        steps = null;
        row.appendChild(thinkingEl(b.thinking, false));
      } else if (b.type === 'text' && b.text) {
        steps = null;
        const body = el('div', 'body');
        body.appendChild(renderMarkdown(b.text));
        row.appendChild(body);
        fullText += (fullText ? '\n\n' : '') + b.text;
      } else if (b.type === 'tool_use') {
        const r = results.get(b.id);
        const waiting = live && live.approvals.some((a) => a.id === b.id);
        const status = r ? (r.is_error ? 'error' : 'done') : waiting ? 'waiting' : live ? 'running' : 'error';
        addStep(stepEl({ id: b.id, name: b.name, input: b.input, result: r, status }));
      } else if (b.type === 'server_tool_use') {
        addStep(webResultEl(b, serverResults.get(b.id)));
      } else if (b.type === 'fallback') {
        row.appendChild(el('div', 'notice', `${modelName(b.from?.model)} declined, so ${modelName(b.to?.model)} continued the answer.`));
      }
    }
  }
  if (last && last.stopReason === 'refusal') row.appendChild(el('div', 'notice', 'Claude declined to continue with this one.'));
  if (last && last.stopReason === 'max_tokens') row.appendChild(el('div', 'notice', 'The answer hit the length limit. Ask it to continue.'));
  if (last && last.stopped) row.appendChild(el('div', 'notice', 'You stopped this.'));

  if (live) appendLive(row, live);
  else if (last) {
    const actions = el('div', 'msg-actions');
    const copy = el('button', 'icon-btn', '⧉');
    copy.title = 'Copy';
    copy.type = 'button';
    copy.addEventListener('click', () => {
      navigator.clipboard.writeText(fullText);
      toast('Copied');
    });
    actions.appendChild(copy);
    const meta = [[...models].join(', ')];
    if (cost > 0) meta.push(money(cost));
    actions.appendChild(el('span', 'meta', meta.filter(Boolean).join(' · ')));
    row.appendChild(actions);
  }
  return row;
}

// The part of a turn that is still being written.
function appendLive(row, live) {
  for (const n of live.notices) row.appendChild(el('div', 'notice', n));
  let steps = null;
  let lastBody = null;
  for (const b of live.blocks) {
    if (!b) continue;
    if (b.type === 'thinking' && b.text) {
      steps = null;
      row.appendChild(thinkingEl(b.text, !live.blocks.some((x) => x && x.type === 'text' && x.text)));
    } else if (b.type === 'text' && b.text) {
      steps = null;
      lastBody = el('div', 'body');
      lastBody.appendChild(renderMarkdown(b.text));
      row.appendChild(lastBody);
    } else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
      if (!steps) {
        steps = el('div', 'steps');
        row.appendChild(steps);
      }
      const label = b.type === 'server_tool_use' ? describeTool(b.name, b.input || {}) : `${describeTool(b.name)}${b.size > 2000 ? ` (writing… ${Math.round(b.size / 1000)}k)` : ''}`;
      const d = el('details', 'step running');
      const s = el('summary');
      const icon = el('span', 'step-icon');
      icon.appendChild(el('span', 'spinner'));
      s.appendChild(icon);
      s.appendChild(el('span', 'step-label', label));
      d.appendChild(s);
      steps.appendChild(d);
    }
  }
  for (const a of live.approvals) row.appendChild(approvalEl(a));
  if (!live.approvals.length) {
    const dot = el('span', 'cursor');
    if (lastBody && lastBody === row.lastElementChild) (lastBody.lastElementChild?.lastElementChild || lastBody).appendChild(dot);
    else {
      const w = el('div', 'waiting');
      w.appendChild(dot);
      if (live.toolLabel) w.appendChild(document.createTextNode(live.toolLabel));
      row.appendChild(w);
    }
  }
}

function approvalEl(a) {
  const box = el('div', 'approval');
  const titles = { edit: 'Claude wants to change a file', command: 'Claude wants to run a command', addon: `Claude wants to use ${a.server || 'an add-on'}` };
  box.appendChild(el('div', 'approval-title', titles[a.kind] || 'Claude wants to take a step'));
  box.appendChild(el('div', '', a.label));
  const i = a.input || {};
  if (a.name === 'run_command') box.appendChild(el('pre', '', i.command));
  else if (a.name === 'edit_file') {
    const pre = el('pre');
    pre.appendChild(el('div', 'diff-old', String(i.old_text || '').split('\n').map((l) => `- ${l}`).join('\n')));
    pre.appendChild(el('div', 'diff-new', String(i.new_text || '').split('\n').map((l) => `+ ${l}`).join('\n')));
    box.appendChild(pre);
  } else if (a.name === 'write_file') box.appendChild(el('pre', '', String(i.content || '').slice(0, 4000)));
  else box.appendChild(el('pre', '', JSON.stringify(i, null, 2).slice(0, 4000)));
  const actions = el('div', 'approval-actions');
  const btn = (label, cls, decision) => {
    const b = el('button', `btn ${cls}`, label);
    b.type = 'button';
    b.addEventListener('click', () => answerApproval(a, decision));
    actions.appendChild(b);
  };
  btn('Allow', 'primary', 'allow');
  btn('Allow everything in this task', '', 'allow_all');
  btn('Deny', '', 'deny');
  box.appendChild(actions);
  return box;
}

async function answerApproval(a, decision) {
  const live = state.live.get(a.conversationId);
  if (live) live.approvals = live.approvals.filter((x) => x.id !== a.id);
  await window.kite.approve(a.conversationId, a.id, decision);
  renderThread();
  renderSidebar();
}

function renderThread() {
  const c = state.current;
  const live = c && state.live.get(c.id);
  const empty = !c || (c.messages.length === 0 && !live);
  $('app').classList.toggle('empty', empty);
  $('welcome').hidden = !empty;
  $('thread').hidden = empty;
  if (empty) {
    updateGreeting();
    return;
  }
  // Keep the open/closed state of step boxes across re-renders.
  const openKeys = new Set([...document.querySelectorAll('#messages details.step[open]')].map((d) => d.dataset.key));
  const box = $('messages');
  const keepScroll = $('thread').scrollTop;
  box.replaceChildren();
  let turn = [];
  for (const m of c.messages) {
    if (isRealUser(m)) {
      if (turn.length) box.appendChild(turnEl(turn, null));
      turn = [];
      box.appendChild(userMessageEl(m));
    } else turn.push(m);
  }
  if (turn.length || live) box.appendChild(turnEl(turn, live));
  if (c.notice) box.appendChild(el('div', 'notice', c.notice));
  if (c.error) {
    const row = el('div', 'msg assistant error');
    row.appendChild(el('div', 'body', c.error));
    box.appendChild(row);
  }
  box.querySelectorAll('details.step').forEach((d) => openKeys.has(d.dataset.key) && (d.open = true));
  $('thread').scrollTop = keepScroll;
}

let liveFrame = 0;
function renderLive() {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    const t = $('thread');
    const near = t.scrollHeight - t.scrollTop - t.clientHeight < 160;
    renderThread();
    if (near) t.scrollTop = t.scrollHeight;
  });
}

function updateGreeting() {
  const p = projectOf(state.current);
  const sub = $('welcomeSub');
  if (p) {
    const isCoord = state.current && state.current.role === 'coordinator';
    $('greeting').textContent = p.name;
    sub.hidden = false;
    sub.textContent = isCoord
      ? 'This is the project chat. Ask about the project, or describe bigger work and Claude will start threads for it.'
      : p.folder
        ? `New thread. Claude can work with the files in ${p.folder}.`
        : 'New thread. Choose a folder in the project settings to let Claude work with files.';
    return;
  }
  sub.hidden = true;
  const h = new Date().getHours();
  const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const name = (state.settings.name || '').trim();
  $('greeting').textContent = name ? `${part}, ${name}` : part;
}

// ---------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------

const input = $('input');

function autoGrow() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 300)}px`;
}

function isBusy() {
  return !!(state.currentId && state.live.has(state.currentId));
}

function renderComposerState() {
  const busy = isBusy();
  const hasContent = input.value.trim().length > 0 || state.attachments.length > 0;
  const btn = $('sendBtn');
  btn.classList.toggle('stop', busy);
  btn.title = busy ? 'Stop' : 'Send (Enter)';
  btn.disabled = !busy && (!hasContent || !state.hasKey);
  $('noKeyBanner').hidden = state.hasKey;
  const mode = currentMode();
  const agentBtn = $('agentBtn');
  agentBtn.classList.toggle('on', mode === 'agent');
  agentBtn.disabled = busy || !!(state.current && state.current.role === 'coordinator');
  agentBtn.title = mode === 'agent' ? 'Agent mode is on: Claude can use tools, files, skills and add-ons. Click to turn off.' : 'Turn on agent mode';
  const c = state.current;
  input.placeholder = c && c.messages.length ? 'Reply…' : mode === 'agent' ? 'What should Claude work on? Type / for skills' : 'How can I help you today?';
  btn.title = busy ? 'Stop' : state.settings && state.settings.enterToSend === false ? 'Send (Ctrl+Enter)' : 'Send (Enter)';
  renderFolderChip();
}

$('agentBtn').addEventListener('click', async () => {
  const next = currentMode() === 'agent' ? 'chat' : 'agent';
  if (state.current) {
    state.current = await window.kite.setChatMode(state.current.id, next);
    await refreshChats();
  } else state.draftMode = next;
  renderComposerState();
});

// The models to offer: Kite's own, or, for a key from another provider that
// lists its models, the Claude models it offers.
function pickerModels() {
  const k = state.keys.find((x) => x.active);
  if (!k || !k.baseURL || !k.models || !k.models.length) return state.models;
  const known = state.models.filter((m) => k.models.includes(m.id));
  const extra = k.models
    .filter((id) => !state.models.some((m) => m.id === id) && /claude/i.test(id))
    .map((id) => ({ id, name: id, blurb: "From your key's provider" }));
  const list = [...known, ...extra];
  return list.length ? list : state.models;
}

function renderPickers() {
  const models = pickerModels();
  let model = models.find((m) => m.id === state.settings.model);
  if (!model) {
    model = models[0];
    state.settings.model = model.id;
    window.kite.updateSettings({ model: model.id }).then((st) => (state.settings = st));
  }
  $('modelBtn').textContent = model.name;
  const effort = state.efforts.find((e) => e.id === state.settings.effort) || state.efforts[1];
  $('effortBtn').textContent = effort.name;

  const fillMenu = (menu, items, selectedId, onPick) => {
    menu.replaceChildren();
    for (const it of items) {
      const b = el('button', it.id === selectedId ? 'selected' : '');
      b.type = 'button';
      const top = el('span', '', it.name);
      if (it.id === selectedId) top.appendChild(el('span', 'check', '✓'));
      b.appendChild(top);
      b.appendChild(el('span', 'sub', it.blurb));
      b.addEventListener('click', async () => {
        closeMenus();
        await onPick(it.id);
      });
      menu.appendChild(b);
    }
  };
  fillMenu($('modelMenu'), models, model.id, async (id) => {
    state.settings = await window.kite.updateSettings({ model: id });
    renderPickers();
  });
  fillMenu($('effortMenu'), state.efforts, effort.id, async (id) => {
    state.settings = await window.kite.updateSettings({ effort: id });
    renderPickers();
  });
}

$('modelBtn').addEventListener('click', () => {
  const open = $('modelMenu').hidden;
  closeMenus();
  $('modelMenu').hidden = !open;
});
$('effortBtn').addEventListener('click', () => {
  const open = $('effortMenu').hidden;
  closeMenus();
  $('effortMenu').hidden = !open;
});

// "/" opens a list of skills.
let slashIndex = 0;
function slashMatches() {
  const m = /^\/([a-z0-9_-]*)$/i.exec(input.value);
  if (!m || currentMode() !== 'agent') return [];
  return state.skills.filter((s) => s.enabled && s.name.startsWith(m[1].toLowerCase())).slice(0, 12);
}
function renderSlash() {
  const menu = $('slashMenu');
  const items = slashMatches();
  menu.hidden = !items.length;
  menu.replaceChildren();
  slashIndex = Math.min(slashIndex, Math.max(0, items.length - 1));
  items.forEach((s, i) => {
    const b = el('button', i === slashIndex ? 'selected' : '');
    b.type = 'button';
    b.appendChild(el('span', '', `/${s.name}`));
    b.appendChild(el('span', 'sub', (s.description || '').slice(0, 120)));
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      pickSlash(s);
    });
    menu.appendChild(b);
  });
}
function pickSlash(s) {
  input.value = `/${s.name} `;
  $('slashMenu').hidden = true;
  input.focus();
  renderComposerState();
}

input.addEventListener('input', () => {
  autoGrow();
  renderComposerState();
  renderSlash();
});
input.addEventListener('keydown', (e) => {
  const items = $('slashMenu').hidden ? [] : slashMatches();
  if (items.length) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      slashIndex = (slashIndex + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      renderSlash();
      return;
    }
    if (e.key === 'Tab' || e.key === 'Enter') {
      e.preventDefault();
      pickSlash(items[slashIndex]);
      return;
    }
    if (e.key === 'Escape') {
      $('slashMenu').hidden = true;
      return;
    }
  }
  const enterSends = state.settings.enterToSend !== false;
  if (e.key === 'Enter' && !e.isComposing && (enterSends ? !e.shiftKey : e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    if (!isBusy()) submit();
  }
});
$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  if (isBusy()) window.kite.stop(state.currentId);
  else submit();
});

function newLive() {
  return { blocks: [], approvals: [], notices: [], toolLabel: '' };
}

async function submit() {
  const text = input.value.trim();
  if (!text && state.attachments.length === 0) return;
  if (!state.hasKey) return openSettings();

  if (!state.currentId) {
    const opts = { model: state.settings.model, projectId: state.draftProjectId, mode: state.draftMode };
    if (state.draftFolder !== undefined) opts.folder = state.draftFolder || null;
    const c = await window.kite.createChat(opts);
    state.draftFolder = undefined;
    state.currentId = c.id;
    state.current = c;
    state.draftProjectId = null;
    state.chats.unshift({ id: c.id, title: c.title, updatedAt: c.updatedAt, starred: false, projectId: c.projectId, role: c.role, mode: c.mode });
  }
  const id = state.currentId;
  const attachments = state.attachments;
  state.attachments = [];
  renderAttachments();
  input.value = '';
  autoGrow();
  $('slashMenu').hidden = true;

  delete state.current.error;
  delete state.current.notice;
  state.current.messages.push({ role: 'user', text, attachments: attachments.map(({ name, kind }) => ({ name, kind })), content: [] });
  state.live.set(id, newLive());
  renderAll();
  scrollToBottom(true);

  window.kite.send({ conversationId: id, text, attachments, model: state.settings.model, effort: state.settings.effort, mode: currentMode() });
}

window.kite.onChatEvent(async (ev) => {
  const id = ev.conversationId;
  let live = state.live.get(id);
  if (ev.type === 'start' && !live) {
    // A task started elsewhere (for example a thread the project chat started).
    live = newLive();
    state.live.set(id, live);
    if (!state.chats.some((c) => c.id === id)) await refreshChats();
    renderSidebar();
  }
  if (!live && !['done', 'error'].includes(ev.type)) return;
  const isCurrent = state.currentId === id;

  switch (ev.type) {
    case 'step_start':
      live.blocks = [];
      live.toolLabel = '';
      break;
    case 'block_start':
      live.blocks[ev.index] = { ...ev.block, text: '', size: 0 };
      break;
    case 'thinking':
    case 'text':
      if (live.blocks[ev.index]) live.blocks[ev.index].text += ev.text;
      break;
    case 'input_delta':
      if (live.blocks[ev.index]) live.blocks[ev.index].size += ev.size;
      break;
    case 'notice':
      live.notices.push(ev.text);
      break;
    case 'message':
      // A finished step: it now lives in the conversation itself.
      live.blocks = [];
      if (isCurrent && state.current) state.current.messages.push(ev.message);
      break;
    case 'tool_start':
      live.toolLabel = ev.label;
      break;
    case 'tool_done':
      live.toolLabel = '';
      break;
    case 'approval':
      live.approvals.push({ ...ev.request, conversationId: id });
      renderSidebar();
      if (!isCurrent) toast(`A thread needs your OK: ${ev.request.label}`);
      break;
    case 'done':
    case 'error': {
      state.live.delete(id);
      if (ev.settings) {
        state.settings = ev.settings;
        renderSpend();
      }
      if (isCurrent) {
        const fresh = await window.kite.getChat(id);
        state.current = fresh;
        if (fresh && ev.error) fresh.error = ev.error;
        if (fresh && ev.limited) fresh.notice = live && live.notices.length ? live.notices[live.notices.length - 1] : 'Paused at the spending limit.';
        if (ev.type === 'error' && !input.value) {
          input.value = ev.restoreText || '';
          state.attachments = ev.restoreAttachments || [];
          renderAttachments();
          autoGrow();
        }
        renderAll();
        scrollToBottom(false);
      } else if (ev.error) toast(ev.error);
      await refreshChats();
      await refreshProjects();
      return;
    }
    default:
      break;
  }
  if (isCurrent) {
    renderLive();
    if (ev.type === 'approval' || ev.type === 'start') renderComposerState();
  }
});

window.kite.onRenamed(async ({ id, title, settings }) => {
  if (settings) {
    state.settings = settings;
    renderSpend();
  }
  if (state.current && state.current.id === id) state.current.title = title;
  await refreshChats();
  renderTopbar();
});
window.kite.onChatsChanged(() => refreshChats());
window.kite.onSettings((settings) => {
  state.settings = settings;
  renderSpend();
});

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const TEXT_EXT = /\.(txt|md|csv|json|html?|css|js|ts|py|java|c|cpp|h|cs|xml|ya?ml|log|ini|sql|sh|bat|ps1|lua|luau)$/i;
const LIMITS = { image: 5 * 1024 * 1024, pdf: 30 * 1024 * 1024, text: 2 * 1024 * 1024 };

function readFile(file) {
  return new Promise((resolve, reject) => {
    let kind;
    if (IMAGE_TYPES.includes(file.type)) kind = 'image';
    else if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) kind = 'pdf';
    else if (file.type.startsWith('text/') || TEXT_EXT.test(file.name)) kind = 'text';
    else return reject(new Error(`"${file.name}" isn't a supported file type. Try a photo, PDF or text file.`));
    if (file.size > LIMITS[kind]) {
      return reject(new Error(`"${file.name}" is too big (limit ${Math.round(LIMITS[kind] / 1024 / 1024)} MB).`));
    }
    const r = new FileReader();
    r.onerror = () => reject(new Error(`Couldn't read "${file.name}".`));
    if (kind === 'text') {
      r.onload = () => resolve({ kind, name: file.name, text: String(r.result) });
      r.readAsText(file);
    } else {
      r.onload = () => {
        const url = String(r.result);
        resolve({ kind, name: file.name, mediaType: kind === 'pdf' ? 'application/pdf' : file.type, data: url.slice(url.indexOf(',') + 1), preview: kind === 'image' ? url : null });
      };
      r.readAsDataURL(file);
    }
  });
}

async function addFiles(fileList) {
  for (const f of Array.from(fileList)) {
    try {
      state.attachments.push(await readFile(f));
    } catch (err) {
      toast(err.message);
    }
  }
  renderAttachments();
  renderComposerState();
  input.focus();
}

function renderAttachments() {
  const box = $('attachments');
  box.replaceChildren();
  state.attachments.forEach((a, i) => {
    const chip = el('span', 'file-chip');
    if (a.preview) {
      const img = el('img');
      img.src = a.preview;
      chip.appendChild(img);
    } else chip.appendChild(document.createTextNode('📄'));
    chip.appendChild(document.createTextNode(` ${a.name}`));
    const x = el('button', '', '✕');
    x.type = 'button';
    x.title = 'Remove';
    x.addEventListener('click', () => {
      state.attachments.splice(i, 1);
      renderAttachments();
      renderComposerState();
    });
    chip.appendChild(x);
    box.appendChild(chip);
  });
}

$('attachBtn').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (e) => {
  addFiles(e.target.files);
  e.target.value = '';
});
input.addEventListener('paste', (e) => {
  const files = Array.from(e.clipboardData?.files || []);
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
});
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  $('dropOverlay').hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('dropOverlay').hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('dropOverlay').hidden = true;
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});

// ---------------------------------------------------------------------------
// Spend counter
// ---------------------------------------------------------------------------

function renderSpend() {
  const { spent, creditTotal } = state.settings;
  const pct = creditTotal > 0 ? (spent / creditTotal) * 100 : 0;
  $('spendText').textContent = `${money(spent)} of $${Number(creditTotal).toFixed(0)}`;
  const fill = $('spendFill');
  fill.style.width = `${Math.min(100, pct)}%`;
  fill.classList.toggle('warn', pct >= 75 && pct < 100);
  fill.classList.toggle('over', pct >= 100);
  $('spendBtn').title = `About ${money(Math.max(0, creditTotal - spent))} left (estimate). Click for details.`;
}

// ---------------------------------------------------------------------------
// Projects dialog
// ---------------------------------------------------------------------------

let editingProject = null; // project object being edited, or { new: true }

async function openProjectDialog(id) {
  editingProject = id ? await window.kite.getProject(id) : { new: true, name: '', folder: null, instructions: '', memory: '' };
  if (!editingProject) return;
  $('projectDialogTitle').textContent = editingProject.new ? 'New project' : 'Project settings';
  $('projName').value = editingProject.name || '';
  $('projFolder').textContent = editingProject.folder || 'No folder chosen';
  $('projInstructions').value = editingProject.instructions || '';
  $('projMemory').value = editingProject.memory || '';
  $('projFilesField').hidden = !!editingProject.new;
  $('projFilesMsg').textContent = '';
  renderProjectFiles();
  $('projDeleteBtn').hidden = !!editingProject.new;
  $('projSaveBtn').textContent = editingProject.new ? 'Create project' : 'Save';
  $('projectDialog').returnValue = '';
  $('projectDialog').showModal();
  $('projName').focus();
}

function renderProjectFiles() {
  const list = $('projFiles');
  list.replaceChildren();
  const files = editingProject.knowledge || [];
  files.forEach((f, i) => {
    const li = el('li', 'item');
    const main = el('div', 'item-main');
    main.appendChild(el('div', 'item-title', f.name));
    main.appendChild(el('div', 'item-sub', `${Math.max(1, Math.round(f.text.length / 1000))}k characters`));
    li.appendChild(main);
    const rm = el('button', 'link-btn danger-text', 'Remove');
    rm.type = 'button';
    rm.addEventListener('click', async () => {
      const knowledge = files.filter((_, j) => j !== i);
      editingProject = { ...(await window.kite.updateProject(editingProject.id, { knowledge })) };
      renderProjectFiles();
    });
    const actions = el('div', 'item-actions');
    actions.appendChild(rm);
    li.appendChild(actions);
    list.appendChild(li);
  });
}

$('projAddFilesBtn').addEventListener('click', async () => {
  const r = await window.kite.addProjectFiles(editingProject.id);
  if (!r.ok) {
    $('projFilesMsg').textContent = r.error;
    return;
  }
  editingProject = { ...r.project };
  renderProjectFiles();
  $('projFilesMsg').textContent = r.skipped && r.skipped.length ? `Skipped (not text, or too big): ${r.skipped.join(', ')}` : '';
});

$('newProjectBtn').addEventListener('click', () => openProjectDialog(null));
$('projFolderBtn').addEventListener('click', async () => {
  const folder = await window.kite.pickFolder();
  if (folder) {
    editingProject.folder = folder;
    $('projFolder').textContent = folder;
  }
});
$('projectDialog').addEventListener('close', async () => {
  if ($('projectDialog').returnValue !== 'save' || !editingProject) return;
  const data = {
    name: $('projName').value.trim() || 'New project',
    folder: editingProject.folder || null,
    instructions: $('projInstructions').value,
    memory: $('projMemory').value,
  };
  if (editingProject.new) {
    const p = await window.kite.createProject(data);
    await refreshProjects();
    state.openProjects.add(p.id);
    await openProjectChat(p.id);
  } else {
    await window.kite.updateProject(editingProject.id, data);
    await refreshProjects();
    renderTopbar();
    if (!state.current || !state.current.messages.length) updateGreeting();
  }
});
$('projDeleteBtn').addEventListener('click', () => {
  const p = editingProject;
  $('projectDialog').close();
  confirmAction(`Delete the project "${p.name}" and all its threads? The files in its folder are not touched.`, 'Delete', async () => {
    await window.kite.deleteProject(p.id);
    if (state.current && state.current.projectId === p.id) newChat();
    await refreshProjects();
    await refreshChats();
  });
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function renderUser() {
  const name = (state.settings.name || '').trim();
  $('avatar').textContent = (name[0] || 'K').toUpperCase();
  $('userName').textContent = name || 'Settings';
}

function renderKeyStatus() {
  $('keyStatus').textContent = state.hasKey ? '' : 'No key saved yet. Add one below to start chatting.';
  $('keyStatus').hidden = state.hasKey;
  const list = $('keyList');
  list.replaceChildren();
  for (const k of state.keys) {
    if (k.active) Object.assign(k, { spent: state.settings.spent, creditTotal: state.settings.creditTotal });
    const li = el('li', `item${k.active ? ' active' : ''}`);
    const main = el('div', 'item-main');
    const top = el('div', 'item-title', k.label);
    if (k.active) top.appendChild(el('span', 'badge', 'In use'));
    main.appendChild(top);
    main.appendChild(el('div', 'item-sub', `${k.hint} · ${money(k.spent)} of $${Number(k.creditTotal).toFixed(0)} used`));
    if (k.baseURL) main.appendChild(el('div', 'item-sub', `Through ${k.baseURL}${k.models ? ` · ${k.models.filter((m) => /claude/i.test(m)).length} Claude models` : ''}`));
    li.appendChild(main);
    const actions = el('div', 'item-actions');
    if (!k.active) {
      const use = el('button', 'btn small', 'Use this key');
      use.type = 'button';
      use.addEventListener('click', async () => applyKeyState(await window.kite.useKey(k.id), `Now using "${k.label}".`));
      actions.appendChild(use);
    }
    const rename = el('button', 'link-btn', 'Rename');
    rename.type = 'button';
    rename.addEventListener('click', () => {
      const inp = el('input', 'inline-edit');
      inp.value = k.label;
      top.replaceWith(inp);
      inp.focus();
      inp.select();
      const done = async () => applyKeyState(await window.kite.updateKey(k.id, { label: inp.value }));
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          inp.blur();
        }
      });
      inp.addEventListener('blur', done, { once: true });
    });
    actions.appendChild(rename);
    const remove = el('button', 'link-btn danger-text', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', () =>
      confirmAction(`Remove the key "${k.label}" from Kite? Your chats stay. You can add the key again later.`, 'Remove', async () =>
        applyKeyState(await window.kite.removeKey(k.id), 'Key removed.')
      )
    );
    actions.appendChild(remove);
    li.appendChild(actions);
    list.appendChild(li);
  }
  $('keyCreditInput').value = state.keys.length ? '' : state.settings.creditTotal;
  $('creditInput').value = state.settings.creditTotal;
  $('spentInput').value = Number(state.settings.spent).toFixed(2);
}

function applyKeyState(res, message) {
  if (!res || !res.ok) return;
  state.keys = res.keys;
  state.hasKey = res.hasKey;
  state.keyHint = res.keyHint;
  state.settings = res.settings;
  renderKeyStatus();
  renderSpend();
  renderPickers();
  renderComposerState();
  if (message) toast(message);
}

function showTab(name) {
  document.querySelectorAll('#settingsTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.tab-page').forEach((p) => (p.hidden = p.dataset.page !== name));
  if (name === 'skills') renderSkillList();
  if (name === 'addons') renderAddonList();
  if (name === 'memory') loadMemory();
  if (name === 'data') renderUpdate();
}
document.querySelectorAll('#settingsTabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

function renderGeneral() {
  $('nameInput').value = state.settings.name || '';
  $('instructionsInput').value = state.settings.customInstructions || '';
  $('enterToSendInput').checked = state.settings.enterToSend !== false;
  const f = state.settings.defaultFolder;
  $('defaultFolderText').textContent = f || 'None';
  $('defaultFolderClear').hidden = !f;
}

function openSettings(focus, tab = 'general') {
  renderGeneral();
  $('taskLimitInput').value = state.settings.taskLimit;
  $('webSearchInput').checked = !!state.settings.webSearch;
  $('memoryEnabledInput').checked = state.settings.memoryEnabled !== false;
  $('memoryAutoInput').checked = state.settings.memoryAutoUpdate !== false;
  $('autoUpdateInput').checked = state.settings.autoUpdate !== false;
  document.querySelectorAll('input[name="permission"]').forEach((r) => (r.checked = r.value === state.settings.permission));
  $('keyInput').value = '';
  $('keyLabelInput').value = '';
  $('keyBaseInput').value = '';
  $('keyError').hidden = true;
  renderKeyStatus();
  applyTheme();
  if (focus === 'key' || !state.hasKey) tab = 'keys';
  showTab(tab);
  $('settingsDialog').showModal();
  if (tab === 'keys' && (focus === 'key' || !state.hasKey)) $('keyInput').focus();
}

$('settingsBtn').addEventListener('click', () => openSettings());
$('spendBtn').addEventListener('click', () => {
  openSettings(null, 'keys');
  $('spentInput').focus();
});
$('addKeyBtn').addEventListener('click', () => openSettings('key'));

$('saveKeyBtn').addEventListener('click', async () => {
  const btn = $('saveKeyBtn');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  $('keyError').hidden = true;
  const info = { label: $('keyLabelInput').value, baseURL: $('keyBaseInput').value };
  if ($('keyCreditInput').value !== '') info.creditTotal = $('keyCreditInput').value;
  const res = await window.kite.setKey($('keyInput').value, info);
  btn.disabled = false;
  btn.textContent = 'Save key';
  if (!res.ok) {
    $('keyError').textContent = res.error;
    $('keyError').hidden = false;
    return;
  }
  $('keyInput').value = '';
  $('keyLabelInput').value = '';
  $('keyBaseInput').value = '';
  $('keyMore').open = false;
  applyKeyState(res, 'Key saved. You are ready to chat.');
});

document.querySelectorAll('#themeSeg button').forEach((b) =>
  b.addEventListener('click', async () => {
    state.settings = await window.kite.updateSettings({ theme: b.dataset.theme });
    applyTheme();
  })
);
document.querySelectorAll('#sizeSeg button').forEach((b) =>
  b.addEventListener('click', async () => {
    state.settings = await window.kite.updateSettings({ textSize: b.dataset.size });
    applyTheme();
  })
);

$('defaultFolderBtn').addEventListener('click', async () => {
  const folder = await window.kite.pickFolder();
  if (!folder) return;
  state.settings = await window.kite.updateSettings({ defaultFolder: folder });
  renderGeneral();
  renderFolderChip();
});
$('defaultFolderClear').addEventListener('click', async () => {
  state.settings = await window.kite.updateSettings({ defaultFolder: null });
  renderGeneral();
  renderFolderChip();
});

async function saveSettingsFields() {
  const perm = document.querySelector('input[name="permission"]:checked');
  state.settings = await window.kite.updateSettings({
    name: $('nameInput').value.trim(),
    customInstructions: $('instructionsInput').value,
    enterToSend: $('enterToSendInput').checked,
    creditTotal: $('creditInput').value,
    spent: $('spentInput').value,
    taskLimit: $('taskLimitInput').value,
    webSearch: $('webSearchInput').checked,
    memoryEnabled: $('memoryEnabledInput').checked,
    memoryAutoUpdate: $('memoryAutoInput').checked,
    autoUpdate: $('autoUpdateInput').checked,
    permission: perm ? perm.value : state.settings.permission,
  });
  const active = state.keys.find((k) => k.active);
  if (active) {
    active.creditTotal = state.settings.creditTotal;
    active.spent = state.settings.spent;
  }
  renderSpend();
  renderUser();
  renderComposerState();
}
[
  'nameInput',
  'instructionsInput',
  'enterToSendInput',
  'creditInput',
  'spentInput',
  'taskLimitInput',
  'webSearchInput',
  'memoryEnabledInput',
  'memoryAutoInput',
  'autoUpdateInput',
].forEach((id) => $(id).addEventListener('change', saveSettingsFields));
document.querySelectorAll('input[name="permission"]').forEach((r) => r.addEventListener('change', saveSettingsFields));
$('settingsDialog').addEventListener('close', saveSettingsFields);

// ----- memory -----

let memoryDirty = false;
async function loadMemory() {
  if (memoryDirty) return;
  $('memoryText').value = await window.kite.getMemory();
  $('memoryMsg').textContent = '';
}
$('memoryText').addEventListener('input', () => {
  memoryDirty = true;
  $('memoryMsg').textContent = 'Not saved yet';
});
$('memorySaveBtn').addEventListener('click', async () => {
  $('memoryText').value = await window.kite.setMemory($('memoryText').value);
  memoryDirty = false;
  $('memoryMsg').textContent = 'Saved';
});
window.kite.onMemory((text) => {
  if (!memoryDirty) $('memoryText').value = text;
});

// ----- import, backup, updates -----

$('importBtn').addEventListener('click', async () => {
  $('importMsg').textContent = 'Importing…';
  const r = await window.kite.importData();
  if (!r.ok) {
    $('importMsg').textContent = r.error;
    return;
  }
  if (r.canceled) {
    $('importMsg').textContent = '';
    return;
  }
  const { chats, projects, memory, skipped } = r.report;
  const parts = [`${chats} chat${chats === 1 ? '' : 's'}`, `${projects} project${projects === 1 ? '' : 's'}`];
  let msg = `Imported ${parts.join(' and ')}${memory ? ', and added to memory' : ''}.`;
  if (skipped) msg += ` ${skipped} were already here, so they were skipped.`;
  $('importMsg').textContent = msg;
  state.chats = r.conversations;
  state.projects = r.projects;
  memoryDirty = false;
  renderSidebar();
});
$('backupBtn').addEventListener('click', async () => {
  const r = await window.kite.backupData();
  if (!r.ok) toast(r.error);
  else if (!r.canceled) toast('Backup saved.');
});
$('dataFolderBtn').addEventListener('click', () => window.kite.openDataFolder());

function renderUpdate() {
  const u = state.update || { status: 'idle' };
  const texts = {
    idle: `You have Kite ${u.current || ''}.`,
    dev: 'Updates only work in the installed app.',
    checking: 'Checking for a new version…',
    none: `You have the latest version (${u.current || ''}).`,
    downloading: `Downloading Kite ${u.version || ''}… ${u.percent ? `${u.percent}%` : ''}`,
    ready: `Kite ${u.version || ''} is ready. Restart Kite to finish updating (it also updates the next time you close it).`,
    error: u.error || "Couldn't check for updates.",
  };
  $('updateText').textContent = texts[u.status] || texts.idle;
  $('installUpdateBtn').hidden = u.status !== 'ready';
  $('checkUpdateBtn').disabled = ['checking', 'downloading'].includes(u.status);
  $('updateBanner').hidden = u.status !== 'ready';
  $('updateBannerText').textContent = `Kite ${u.version || ''} is ready.`;
  $('updateTokenMsg').textContent = state.hasUpdateToken ? 'A token is saved.' : '';
}
window.kite.onUpdate((u) => {
  state.update = u;
  renderUpdate();
});
$('checkUpdateBtn').addEventListener('click', async () => {
  state.update = await window.kite.checkUpdate();
  renderUpdate();
});
const installUpdate = () => window.kite.installUpdate();
$('installUpdateBtn').addEventListener('click', installUpdate);
$('updateBanner').addEventListener('click', installUpdate);
$('updateTokenBtn').addEventListener('click', async () => {
  state.hasUpdateToken = await window.kite.setUpdateToken($('updateTokenInput').value);
  $('updateTokenInput').value = '';
  renderUpdate();
  if (state.hasUpdateToken) {
    state.update = await window.kite.checkUpdate();
    renderUpdate();
  }
});

// ----- skills -----

function optionToggles(opts, list) {
  for (const [label, checked, fn] of list) {
    const l = el('label');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => fn(cb.checked));
    l.appendChild(cb);
    l.appendChild(document.createTextNode(label));
    opts.appendChild(l);
  }
}

function renderSkillList() {
  const ul = $('skillList');
  ul.replaceChildren();
  if (!state.skills.length) {
    ul.appendChild(el('li', 'empty', 'No skills yet. Add some below.'));
    return;
  }
  for (const s of state.skills) {
    const li = el('li');
    const main = el('div', 'item-main');
    main.appendChild(el('div', 'item-title', `/${s.name}`));
    main.appendChild(el('div', 'item-sub', s.description || ''));
    li.appendChild(main);
    const opts = el('div', 'item-opts');
    optionToggles(opts, [
      ['On', s.enabled, async (v) => {
        state.skills = await window.kite.setSkill(s.name, { enabled: v });
        renderSkillList();
      }],
      ['Always on', s.alwaysOn, async (v) => {
        state.skills = await window.kite.setSkill(s.name, { alwaysOn: v });
        renderSkillList();
      }],
    ]);
    const rm = el('button', 'link-btn', 'Remove');
    rm.type = 'button';
    rm.addEventListener('click', async () => {
      state.skills = await window.kite.removeSkill(s.name);
      renderSkillList();
    });
    opts.appendChild(rm);
    li.appendChild(opts);
    ul.appendChild(li);
  }
}

async function skillAction(promise) {
  $('skillMsg').textContent = 'Working…';
  const r = await promise;
  if (!r.ok) {
    $('skillMsg').textContent = r.error;
    return;
  }
  state.skills = r.list;
  renderSkillList();
  $('skillMsg').textContent = r.added.length ? `Added: ${r.added.join(', ')}` : 'Nothing new was added.';
}
$('skillUrlBtn').addEventListener('click', () => skillAction(window.kite.installSkillGitHub($('skillUrlInput').value)));
$('skillZipBtn').addEventListener('click', () => skillAction(window.kite.installSkillZip()));
$('skillFolderBtn').addEventListener('click', () => skillAction(window.kite.installSkillFolder()));
$('skillClaudeCodeBtn').addEventListener('click', () => skillAction(window.kite.importClaudeCodeSkills()));
$('skillOpenBtn').addEventListener('click', () => window.kite.openSkillsFolder());

// ----- add-ons -----

async function renderAddonList(list) {
  const items = list || (await window.kite.listAddons());
  const ul = $('addonList');
  ul.replaceChildren();
  if (!items.length) {
    ul.appendChild(el('li', 'empty', 'No add-ons yet. Import them from the Claude app, or add one by hand.'));
    return;
  }
  for (const a of items) {
    const li = el('li');
    const main = el('div', 'item-main');
    const title = el('div', 'item-title', `${a.name} `);
    const label = a.status === 'on' ? `running · ${a.toolCount} tools` : a.status === 'error' ? 'problem' : a.status === 'starting' ? 'starting…' : 'starts when needed';
    title.appendChild(el('span', `status ${a.status === 'on' ? 'on' : a.status === 'error' ? 'error' : ''}`, label));
    main.appendChild(title);
    main.appendChild(el('div', 'item-sub', a.error ? a.error : `${a.command} ${(a.args || []).join(' ')}`));
    li.appendChild(main);
    const opts = el('div', 'item-opts');
    optionToggles(opts, [
      ['On', a.enabled !== false, async (v) => renderAddonList(await window.kite.setAddon(a.name, { enabled: v }))],
      ["Don't ask before using", !!a.autoApprove, async (v) => renderAddonList(await window.kite.setAddon(a.name, { autoApprove: v }))],
    ]);
    const row = el('div');
    const test = el('button', 'link-btn', 'Test');
    test.type = 'button';
    test.addEventListener('click', async () => {
      $('addonMsg').textContent = `Starting ${a.name}…`;
      const r = await window.kite.testAddon(a.name);
      $('addonMsg').textContent = r.ok ? `${a.name} works. Tools: ${r.tools.join(', ') || 'none'}` : `${a.name} didn't start: ${r.error}`;
      renderAddonList();
    });
    const rm = el('button', 'link-btn', 'Remove');
    rm.type = 'button';
    rm.style.marginLeft = '10px';
    rm.addEventListener('click', async () => renderAddonList(await window.kite.removeAddon(a.name)));
    row.appendChild(test);
    row.appendChild(rm);
    opts.appendChild(row);
    li.appendChild(opts);
    ul.appendChild(li);
  }
}

function showAddonReport(report) {
  const box = $('addonReportBox');
  box.hidden = !report || !report.length;
  const ul = $('addonReport');
  ul.replaceChildren();
  for (const r of report || []) {
    const what = !r.exists ? 'not found' : r.servers.length ? `found: ${r.servers.join(', ')}` : 'nothing in it';
    ul.appendChild(el('li', '', `${r.where} (${what})`));
  }
}

$('addonImportBtn').addEventListener('click', async () => {
  $('addonMsg').textContent = 'Looking…';
  const r = await window.kite.importAddons();
  if (!r.ok) {
    $('addonMsg').textContent = r.error;
    return;
  }
  const parts = [];
  if (r.added.length) parts.push(`Imported: ${r.added.join(', ')}.`);
  if (r.skipped && r.skipped.length) parts.push(`Already here: ${r.skipped.join(', ')}.`);
  if (!parts.length) {
    parts.push("Kite didn't find any add-ons in the Claude app's settings. Open \"Where Kite looked\" below to see why, or paste the add-on's settings instead.");
    $('addonReportBox').open = true;
  }
  $('addonMsg').textContent = parts.join(' ');
  showAddonReport(r.report);
  renderAddonList(r.list);
});
$('addonPasteBtn').addEventListener('click', async () => {
  const r = await window.kite.importAddonText($('addonPaste').value);
  if (!r.ok) {
    $('addonMsg').textContent = r.error;
    return;
  }
  $('addonMsg').textContent = r.added.length ? `Added: ${r.added.join(', ')}. Click Test on it to check it starts.` : `Already here: ${r.skipped.join(', ')}.`;
  if (r.added.length) $('addonPaste').value = '';
  renderAddonList(r.list);
});
$('addonAddBtn').addEventListener('click', () => {
  $('addonForm').hidden = false;
  $('addonName').focus();
});
$('addonCancelBtn').addEventListener('click', () => ($('addonForm').hidden = true));
$('addonSaveBtn').addEventListener('click', async () => {
  const args = ($('addonArgs').value.match(/"[^"]*"|\S+/g) || []).map((a) => a.replace(/^"|"$/g, ''));
  const r = await window.kite.saveAddon({ name: $('addonName').value, command: $('addonCommand').value, args });
  if (!r.ok) {
    $('addonMsg').textContent = r.error;
    return;
  }
  $('addonForm').hidden = true;
  ['addonName', 'addonCommand', 'addonArgs'].forEach((id) => ($(id).value = ''));
  renderAddonList(r.list);
});

// ---------------------------------------------------------------------------
// Sidebar buttons and shortcuts
// ---------------------------------------------------------------------------

function toggleSidebar() {
  const collapsed = $('app').classList.toggle('collapsed');
  $('expandBtn').hidden = !collapsed;
}
$('collapseBtn').addEventListener('click', toggleSidebar);
$('expandBtn').addEventListener('click', toggleSidebar);
$('newChatBtn').addEventListener('click', newChat);
$('chatTitle').addEventListener('click', startRename);
$('searchBox').addEventListener('input', (e) => {
  state.search = e.target.value;
  renderSidebar();
});

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') closeMenus();
  if (mod && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    newChat();
  } else if (mod && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    toggleSidebar();
  } else if (mod && e.key === ',') {
    e.preventDefault();
    openSettings();
  }
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

(async function start() {
  const init = await window.kite.init();
  state.settings = init.settings;
  state.hasKey = init.hasKey;
  state.keyHint = init.keyHint;
  state.keys = init.keys;
  state.update = init.update;
  state.hasUpdateToken = init.hasUpdateToken;
  state.models = init.models;
  state.efforts = init.efforts;
  state.chats = init.conversations;
  state.projects = init.projects;
  state.skills = init.skills;
  $('versionText').textContent = `Kite ${init.version}`;
  applyTheme();
  renderPickers();
  renderSpend();
  renderUser();
  renderAll();
  renderUpdate();
  if (!state.hasKey) openSettings('key');
  else input.focus();
})();
