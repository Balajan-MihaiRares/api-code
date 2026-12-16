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
  chats: [], // [{id, title, updatedAt, starred}]
  currentId: null, // null = a new, unsaved chat
  current: null, // full conversation object
  live: new Map(), // conversationId -> { thinking, text, notices[] } while answering
  attachments: [], // pending files for the next message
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
  toast.timer = setTimeout(() => (t.hidden = true), 2600);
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
}
darkQuery.addEventListener('change', () => state.settings && applyTheme());

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

function renderSidebar() {
  const q = state.search.trim().toLowerCase();
  const visible = state.chats.filter((c) => !q || (c.title || '').toLowerCase().includes(q));
  const starred = visible.filter((c) => c.starred);
  const recent = visible.filter((c) => !c.starred);

  const fill = (ul, items) => {
    ul.replaceChildren();
    for (const c of items) ul.appendChild(chatItem(c));
  };
  fill($('starredList'), starred);
  fill($('recentList'), recent);
  $('starredSection').hidden = starred.length === 0;
  $('noChats').hidden = recent.length > 0;
  $('noChats').textContent = q ? 'No chats match.' : 'Your chats will show up here.';
}

function chatItem(c) {
  const li = el('li', 'chat-item' + (c.id === state.currentId ? ' active' : ''));
  li.title = c.title;
  if (state.live.has(c.id)) li.appendChild(el('span', 'busy-dot'));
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
  if (!e.target.closest('.menu') && !e.target.closest('.picker-btn') && !e.target.closest('.dots')) closeMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenus();
});

function openChatMenu(c, anchor) {
  closeMenus();
  const menu = el('div', 'menu');
  const add = (label, fn, cls) => {
    const b = el('button', cls || '', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      closeMenus();
      fn();
    });
    menu.appendChild(b);
  };
  add(c.starred ? 'Unstar' : 'Star', async () => {
    await window.kite.starChat(c.id, !c.starred);
    await refreshChats();
  });
  add('Rename', () => {
    if (state.currentId !== c.id) openChat(c.id).then(startRename);
    else startRename();
  });
  add('Delete', () => confirmDelete(c), 'danger');
  const r = anchor.getBoundingClientRect();
  menu.style.position = 'fixed';
  menu.style.left = `${Math.min(r.left, window.innerWidth - 210)}px`;
  menu.style.top = `${r.bottom + 4}px`;
  document.body.appendChild(menu);
  openMenuEl = menu;
}

async function confirmDelete(c) {
  $('confirmText').textContent = `Delete "${c.title}"? This can't be undone.`;
  const dlg = $('confirmDialog');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener(
    'close',
    async () => {
      if (dlg.returnValue !== 'ok') return;
      await window.kite.deleteChat(c.id);
      state.live.delete(c.id);
      if (state.currentId === c.id) newChat();
      await refreshChats();
    },
    { once: true }
  );
}

async function refreshChats() {
  state.chats = await window.kite.listChats();
  renderSidebar();
}

// ---------------------------------------------------------------------------
// Opening chats
// ---------------------------------------------------------------------------

function newChat() {
  state.currentId = null;
  state.current = null;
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
  renderAll();
  scrollToBottom(true);
  $('input').focus();
}

function renderAll() {
  renderSidebar();
  renderThread();
  renderTopbar();
  renderComposerState();
}

function renderTopbar() {
  const t = $('chatTitle');
  const c = state.current;
  t.hidden = !c;
  if (c) t.textContent = c.title || 'New chat';
  const cost = $('chatCost');
  cost.hidden = !c || !(c.cost > 0);
  if (c) cost.textContent = `This chat: ${money(c.cost)}`;
}

function startRename() {
  const c = state.current;
  if (!c) return;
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
  const near = t.scrollHeight - t.scrollTop - t.clientHeight < 140;
  if (force || near) t.scrollTop = t.scrollHeight;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  return (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

function modelName(id) {
  const m = state.models.find((x) => id && id.startsWith(x.id));
  return m ? m.name : id || '';
}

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

function assistantMessageEl(m) {
  const row = el('div', 'msg assistant');
  const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content || '') }];
  const thinking = blocks.filter((b) => b.type === 'thinking' && b.thinking).map((b) => b.thinking).join('\n\n');
  if (thinking) row.appendChild(thinkingEl(thinking, false));
  for (const b of blocks) {
    if (b.type === 'fallback') row.appendChild(el('div', 'notice', `${modelName(b.from?.model)} declined, so ${modelName(b.to?.model)} continued the answer.`));
  }
  const text = textOf(blocks);
  const body = el('div', 'body');
  body.appendChild(renderMarkdown(text));
  row.appendChild(body);
  if (m.stopReason === 'refusal') row.appendChild(el('div', 'notice', 'Claude declined to answer this one.'));
  if (m.stopReason === 'max_tokens') row.appendChild(el('div', 'notice', 'The answer hit the length limit. Ask it to continue.'));
  if (m.stopped) row.appendChild(el('div', 'notice', 'You stopped this answer.'));

  const actions = el('div', 'msg-actions');
  const copy = el('button', 'icon-btn', '⧉');
  copy.title = 'Copy';
  copy.type = 'button';
  copy.addEventListener('click', () => {
    navigator.clipboard.writeText(text);
    toast('Copied');
  });
  actions.appendChild(copy);
  const meta = [modelName(m.model)];
  if (m.cost > 0) meta.push(money(m.cost));
  actions.appendChild(el('span', 'meta', meta.filter(Boolean).join(' · ')));
  row.appendChild(actions);
  return row;
}

function liveMessageEl(live) {
  const row = el('div', 'msg assistant live');
  row.id = 'liveMsg';
  for (const n of live.notices) row.appendChild(el('div', 'notice', n));
  if (live.thinking) row.appendChild(thinkingEl(live.thinking, !live.text));
  const body = el('div', 'body');
  if (live.text) {
    body.appendChild(renderMarkdown(live.text));
    body.lastElementChild?.lastElementChild?.appendChild(el('span', 'cursor')) || body.appendChild(el('span', 'cursor'));
  } else if (!live.thinking) {
    const w = el('span', 'waiting');
    w.appendChild(el('span', 'cursor'));
    body.appendChild(w);
  }
  row.appendChild(body);
  return row;
}

function renderThread() {
  const c = state.current;
  const empty = !c || c.messages.length === 0;
  $('app').classList.toggle('empty', empty && !(c && state.live.has(c.id)));
  $('welcome').hidden = !$('app').classList.contains('empty');
  $('thread').hidden = $('app').classList.contains('empty');
  if ($('thread').hidden) {
    updateGreeting();
    return;
  }
  const box = $('messages');
  box.replaceChildren();
  for (const m of c.messages) box.appendChild(m.role === 'user' ? userMessageEl(m) : assistantMessageEl(m));
  const live = state.live.get(c.id);
  if (live) box.appendChild(liveMessageEl(live));
  if (c.error) {
    const row = el('div', 'msg assistant error');
    row.appendChild(el('div', 'body', c.error));
    box.appendChild(row);
  }
}

let liveFrame = 0;
function renderLive() {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    const c = state.current;
    if (!c) return;
    const live = state.live.get(c.id);
    const old = $('liveMsg');
    if (!live || !old) return renderThread();
    const openBefore = old.querySelector('details.thinking')?.open;
    const fresh = liveMessageEl(live);
    const d = fresh.querySelector('details.thinking');
    if (d && openBefore !== undefined) d.open = openBefore;
    old.replaceWith(fresh);
    scrollToBottom(false);
  });
}

function updateGreeting() {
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
  input.placeholder = state.current && state.current.messages.length ? 'Reply…' : 'How can I help you today?';
}

function renderPickers() {
  const model = state.models.find((m) => m.id === state.settings.model) || state.models[0];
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
  fillMenu($('modelMenu'), state.models, model.id, async (id) => {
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

input.addEventListener('input', () => {
  autoGrow();
  renderComposerState();
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!isBusy()) submit();
  }
});
$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  if (isBusy()) window.kite.stop(state.currentId);
  else submit();
});

async function submit() {
  const text = input.value.trim();
  if (!text && state.attachments.length === 0) return;
  if (!state.hasKey) return openSettings();

  if (!state.currentId) {
    const c = await window.kite.createChat({ model: state.settings.model });
    state.currentId = c.id;
    state.current = c;
    state.chats.unshift({ id: c.id, title: c.title, updatedAt: c.updatedAt, starred: false });
  }
  const id = state.currentId;
  const attachments = state.attachments;
  state.attachments = [];
  renderAttachments();
  input.value = '';
  autoGrow();

  // Show the message straight away; the main process saves it too.
  delete state.current.error;
  state.current.messages.push({ role: 'user', text, attachments: attachments.map(({ name, kind }) => ({ name, kind })), content: [] });
  state.live.set(id, { thinking: '', text: '', notices: [] });
  renderAll();
  scrollToBottom(true);

  window.kite.send({
    conversationId: id,
    text,
    attachments,
    model: state.settings.model,
    effort: state.settings.effort,
  });
}

window.kite.onChatEvent(async (ev) => {
  const id = ev.conversationId;
  const live = state.live.get(id);
  if (ev.type === 'thinking' && live) live.thinking += ev.text;
  else if (ev.type === 'text' && live) live.text += ev.text;
  else if (ev.type === 'notice' && live) live.notices.push(ev.text);
  else if (ev.type === 'done' || ev.type === 'error') {
    state.live.delete(id);
    if (ev.settings) {
      state.settings = ev.settings;
      renderSpend();
    }
    if (state.currentId === id) {
      const fresh = await window.kite.getChat(id);
      state.current = fresh;
      if (fresh && ev.type === 'error' && ev.error) fresh.error = ev.error;
      if (ev.type === 'error' && !input.value) {
        input.value = ev.restoreText || '';
        state.attachments = ev.restoreAttachments || [];
        renderAttachments();
        autoGrow();
      }
      renderAll();
      scrollToBottom(false);
    } else if (ev.type === 'error' && ev.error) {
      toast(ev.error);
    }
    await refreshChats();
    return;
  }
  if (state.currentId === id) renderLive();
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

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const TEXT_EXT = /\.(txt|md|csv|json|html?|css|js|ts|py|java|c|cpp|h|cs|xml|ya?ml|log|ini|sql|sh|bat|ps1)$/i;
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
// Settings
// ---------------------------------------------------------------------------

function renderUser() {
  const name = (state.settings.name || '').trim();
  $('avatar').textContent = (name[0] || 'K').toUpperCase();
  $('userName').textContent = name || 'Settings';
}

function renderKeyStatus() {
  $('keyStatus').textContent = state.hasKey ? `Saved: ${state.keyHint}` : 'No key saved yet.';
  $('keyStatus').classList.toggle('ok', state.hasKey);
  $('removeKeyBtn').hidden = !state.hasKey;
}

function openSettings(focus) {
  $('nameInput').value = state.settings.name || '';
  $('creditInput').value = state.settings.creditTotal;
  $('spentInput').value = Number(state.settings.spent).toFixed(2);
  $('keyInput').value = '';
  $('keyError').hidden = true;
  renderKeyStatus();
  applyTheme();
  $('settingsDialog').showModal();
  if (focus === 'key' || !state.hasKey) $('keyInput').focus();
}

$('settingsBtn').addEventListener('click', () => openSettings());
$('spendBtn').addEventListener('click', () => {
  openSettings();
  $('spentInput').focus();
});
$('addKeyBtn').addEventListener('click', () => openSettings('key'));

$('saveKeyBtn').addEventListener('click', async () => {
  const btn = $('saveKeyBtn');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  $('keyError').hidden = true;
  const res = await window.kite.setKey($('keyInput').value);
  btn.disabled = false;
  btn.textContent = 'Save key';
  if (!res.ok) {
    $('keyError').textContent = res.error;
    $('keyError').hidden = false;
    return;
  }
  state.hasKey = true;
  state.keyHint = res.keyHint;
  $('keyInput').value = '';
  renderKeyStatus();
  renderComposerState();
  toast('Key saved. You are ready to chat.');
});
$('keyInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('saveKeyBtn').click();
  }
});
$('removeKeyBtn').addEventListener('click', async () => {
  await window.kite.clearKey();
  state.hasKey = false;
  state.keyHint = null;
  renderKeyStatus();
  renderComposerState();
});

document.querySelectorAll('#themeSeg button').forEach((b) =>
  b.addEventListener('click', async () => {
    state.settings = await window.kite.updateSettings({ theme: b.dataset.theme });
    applyTheme();
  })
);

async function saveNumbersAndName() {
  state.settings = await window.kite.updateSettings({
    name: $('nameInput').value.trim(),
    creditTotal: $('creditInput').value,
    spent: $('spentInput').value,
  });
  renderSpend();
  renderUser();
  updateGreeting();
}
['nameInput', 'creditInput', 'spentInput'].forEach((id) => $(id).addEventListener('change', saveNumbersAndName));
$('settingsDialog').addEventListener('close', saveNumbersAndName);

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
  state.models = init.models;
  state.efforts = init.efforts;
  state.chats = init.conversations;
  $('versionText').textContent = `Kite ${init.version}`;
  applyTheme();
  renderPickers();
  renderSpend();
  renderUser();
  renderAll();
  if (!state.hasKey) openSettings('key');
  else input.focus();
})();
