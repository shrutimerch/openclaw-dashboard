'use strict';

// ── Utilities ─────────────────────────────────────────────────────────────────

function fmtTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function fmtTok(n) {
  if (!n) return null;
  if (n >= 1000000) return `${(n/1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n/1000).toFixed(1)}k`;
  return `${n}`;
}

function fmtCost(n) {
  if (!n || n === 0) return null;
  if (n < 0.001) return `$${(n * 1000).toFixed(3)}m`;
  if (n < 0.01)  return `$${n.toFixed(4)}`;
  if (n < 1)     return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

function renderUsage(usage) {
  if (!usage) return '';
  const chips = [];
  const inp = usage.input ?? usage.inputTokens ?? 0;
  const out = usage.output ?? usage.outputTokens ?? 0;
  const cr  = usage.cacheRead ?? 0;
  const cw  = usage.cacheWrite ?? 0;
  if (inp > 0) chips.push(`<span class="tok tok-in">↑${fmtTok(inp)}</span>`);
  if (out > 0) chips.push(`<span class="tok tok-out">↓${fmtTok(out)}</span>`);
  if (cr  > 0) chips.push(`<span class="tok tok-cr">R${fmtTok(cr)}</span>`);
  if (cw  > 0) chips.push(`<span class="tok tok-cw">W${fmtTok(cw)}</span>`);
  const total = usage.cost?.total ?? usage.totalCost ?? null;
  const costStr = fmtCost(total);
  if (costStr) chips.push(`<span class="tok tok-cost">${costStr}</span>`);
  return chips.join('');
}

function fmtDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

function escape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ── Tab switching ─────────────────────────────────────────────────────────────

function setupTabs() {
  const tabs = document.querySelectorAll('.tab');
  const autoRefreshLabel = document.getElementById('auto-refresh-label');
  const refreshBtn = document.getElementById('refresh-btn');

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      document.querySelectorAll('.pane').forEach(p => p.classList.add('hidden'));
      document.getElementById(`pane-${target}`).classList.remove('hidden');

      // Show auto-refresh only on chat tabs
      const showRefresh = target === 'chat' || target === 'telegram';
      autoRefreshLabel.style.display = showRefresh ? '' : 'none';
      refreshBtn.style.display = showRefresh ? '' : 'none';

      if (target === 'docs') loadDocsList();
      if (target === 'telegram') loadTelegramConvo('cto', true);
      if (target === 'backlog') loadBacklog();
    });
  });
}

// ── Chat tab ──────────────────────────────────────────────────────────────────

async function loadChat(initial = false) {
  const chat = document.getElementById('chat');
  if (initial) chat.innerHTML = '<div id="empty">Loading…</div>';

  const res = await fetch('/api/convo');
  if (!res.ok) { chat.innerHTML = `<div id="empty">Error: ${res.status}</div>`; return; }

  const messages = await res.json();
  if (!messages.length) { chat.innerHTML = '<div id="empty">No messages yet.</div>'; return; }

  let html = '';
  let lastDate = null;

  for (const msg of messages) {
    const date = fmtDate(msg.timestamp);
    if (date !== lastDate) {
      html += `<div class="date-divider">${escape(date)}</div>`;
      lastDate = date;
    }

    const senderLabel = msg.sender === 'kaspar' ? '⚙️ Kaspar' : '🌟 Mira';
    const usageHtml = renderUsage(msg.usage);
    const thinkingHtml = msg.thinking
      ? `<details class="thinking">
          <summary>💭 thinking${usageHtml ? ` <span class="thinking-usage">${usageHtml}</span>` : ''}</summary>
          <div class="thinking-body">${escape(msg.thinking)}</div>
        </details>`
      : '';

    html += `<div class="msg ${escape(msg.sender)}">
      <div class="msg-sender">${senderLabel}</div>
      ${thinkingHtml}
      <div class="msg-bubble">${escape(msg.text)}</div>
      <div class="msg-meta">
        <span class="meta-time">${escape(fmtTime(msg.timestamp))}</span>
        ${!msg.thinking ? usageHtml : ''}
      </div>
    </div>`;
  }

  const wasAtBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 50;
  chat.innerHTML = html;
  if (initial || wasAtBottom) chat.scrollTop = chat.scrollHeight;
}

let autoRefreshTimer = null;

function setupAutoRefresh() {
  const checkbox = document.getElementById('auto-refresh');
  const status   = document.getElementById('refresh-status');

  function refreshActive() {
    const activeTab = document.querySelector('.tab.active')?.dataset.tab;
    if (activeTab === 'telegram') loadTelegramConvo(currentTgAgent, false);
    else loadChat(false);
    status.textContent = `Updated ${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  }

  checkbox.addEventListener('change', () => {
    if (checkbox.checked) {
      autoRefreshTimer = setInterval(refreshActive, 10000);
    } else {
      clearInterval(autoRefreshTimer);
      status.textContent = '';
    }
  });

  document.getElementById('refresh-btn').addEventListener('click', refreshActive);
}

// ── Telegram tab ─────────────────────────────────────────────────────────────

let currentTgAgent = 'cto';

function setupTelegramToggles() {
  document.addEventListener('click', e => {
    const btn = e.target.closest('.tg-toggle');
    if (!btn) return;
    document.querySelectorAll('.tg-toggle').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentTgAgent = btn.dataset.agent;
    loadTelegramConvo(currentTgAgent, true);
  });
}

async function loadTelegramConvo(agent, initial = false) {
  const chat = document.getElementById('telegram-chat');
  if (initial) chat.innerHTML = '<div id="empty">Loading…</div>';

  const res = await fetch(`/api/telegram?agent=${agent}`);
  if (!res.ok) { chat.innerHTML = `<div id="empty">Error: ${res.status}</div>`; return; }

  const messages = await res.json();
  if (!messages.length) { chat.innerHTML = '<div id="empty">No messages yet.</div>'; return; }

  const agentLabel = agent === 'cto' ? '⚙️ Kaspar' : '🌟 Mira';
  const agentClass = agent === 'cto' ? 'kaspar' : 'mira';

  let html = '';
  let lastDate = null;

  for (const msg of messages) {
    const date = fmtDate(msg.timestamp);
    if (date !== lastDate) {
      html += `<div class="date-divider">${escape(date)}</div>`;
      lastDate = date;
    }

    const isShruti = msg.sender === 'shruti';
    const senderLabel = isShruti ? '👤 Shruti' : agentLabel;
    const bubbleClass = isShruti ? 'shruti' : agentClass;

    const usageHtml = renderUsage(msg.usage);
    const thinkingHtml = msg.thinking
      ? `<details class="thinking">
          <summary>💭 thinking${usageHtml ? ` <span class="thinking-usage">${usageHtml}</span>` : ''}</summary>
          <div class="thinking-body">${escape(msg.thinking)}</div>
        </details>`
      : '';

    html += `<div class="msg ${escape(bubbleClass)}">
      <div class="msg-sender">${senderLabel}</div>
      ${thinkingHtml}
      <div class="msg-bubble">${escape(msg.text)}</div>
      <div class="msg-meta">
        <span class="meta-time">${escape(fmtTime(msg.timestamp))}</span>
        ${!msg.thinking ? usageHtml : ''}
      </div>
    </div>`;
  }

  const wasAtBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 50;
  chat.innerHTML = html;
  if (initial || wasAtBottom) chat.scrollTop = chat.scrollHeight;
}

// ── Docs tab ──────────────────────────────────────────────────────────────────

let docsLoaded = false;

async function loadDocsList() {
  if (docsLoaded) return Promise.resolve();
  docsLoaded = true;

  const sidebar = document.getElementById('docs-sidebar');
  sidebar.innerHTML = '<div class="docs-loading">Loading…</div>';

  const res = await fetch('/api/docs');
  if (!res.ok) { sidebar.innerHTML = '<div class="docs-loading">Error loading docs</div>'; return; }

  const files = await res.json();

  // Group by top-level folder
  const groups = {};
  for (const f of files) {
    const parts = f.split('/');
    const folder = parts.length > 1 ? parts[0] : '—';
    if (!groups[folder]) groups[folder] = [];
    groups[folder].push(f);
  }

  const folderIcons = {
    marketing: '📢', product: '🎯', strategy: '🗺️', ops: '⚙️', tech: '🔧', '—': '📄'
  };

  let html = '';
  for (const [folder, items] of Object.entries(groups)) {
    const icon = folderIcons[folder] || '📁';
    html += `<div class="docs-group">
      <div class="docs-group-label">${icon} ${escape(folder)}</div>`;
    for (const item of items) {
      const name = item.split('/').pop().replace(/\.md$/, '');
      html += `<div class="docs-item" data-path="${escape(item)}">${escape(name)}</div>`;
    }
    html += `</div>`;
  }

  sidebar.innerHTML = html;

  sidebar.addEventListener('click', e => {
    const item = e.target.closest('.docs-item');
    if (!item) return;
    sidebar.querySelectorAll('.docs-item').forEach(el => el.classList.remove('active'));
    item.classList.add('active');
    loadDoc(item.dataset.path);
  });
}

async function loadDoc(relPath) {
  const content = document.getElementById('docs-content');
  content.innerHTML = '<div class="docs-loading">Loading…</div>';

  const res = await fetch(`/api/doc?path=${encodeURIComponent(relPath)}`);
  if (!res.ok) { content.innerHTML = '<div class="docs-loading">Error loading file</div>'; return; }

  const text = await res.text();
  // Simple markdown-ish rendering: headings, bold, code blocks, paragraphs
  const rendered = renderMarkdown(text);
  content.innerHTML = `<div class="docs-body">${rendered}</div>`;
}

function renderMarkdown(md) {
  // Very lightweight renderer — good enough for these docs
  let html = escape(md);

  // Code blocks (``` ... ```)
  html = html.replace(/```[\w]*\n([\s\S]*?)```/g, (_, code) =>
    `<pre><code>${code}</code></pre>`);

  // Inline code
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

  // Headings
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');

  // Bold
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  // Horizontal rule
  html = html.replace(/^---$/gm, '<hr>');

  // List items
  html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
  html = html.replace(/(<li>[\s\S]*?<\/li>)/g, '<ul>$1</ul>');
  // collapse adjacent </ul><ul>
  html = html.replace(/<\/ul>\s*<ul>/g, '');

  // Paragraphs (double newlines)
  html = html.replace(/\n\n+/g, '</p><p>');
  html = '<p>' + html + '</p>';

  // Clean up p tags around block elements
  html = html.replace(/<p>\s*(<(?:h[123]|pre|ul|hr)[^>]*>)/g, '$1');
  html = html.replace(/(<\/(?:h[123]|pre|ul|hr)>)\s*<\/p>/g, '$1');

  // Single newlines → space
  html = html.replace(/\n/g, ' ');

  return html;
}

// ── Backlog tab ───────────────────────────────────────────────────────────────

const STATUS_CONFIG = {
  'drafting':          { color: '#888',    label: 'Drafting' },
  'awaiting approval': { color: '#f0ad4e', label: 'Awaiting Approval' },
  'approved':          { color: '#5b9bd5', label: 'Approved' },
  'in progress':       { color: '#e8874a', label: 'In Progress' },
  'in review':         { color: '#9b59b6', label: 'In Review' },
  'done':              { color: '#27ae60', label: 'Done' },
};

let backlogData = { tasks: [], completed: [] };
let activeBacklogFilter = 'all';

async function loadBacklog() {
  const list = document.getElementById('backlog-list');
  list.innerHTML = '<div class="docs-loading">Loading…</div>';

  const res = await fetch('/api/backlog');
  if (!res.ok) { list.innerHTML = '<div class="docs-loading">Error loading backlog</div>'; return; }

  backlogData = await res.json();
  backlogData.tasks = backlogData.tasks || [];
  backlogData.completed = backlogData.completed || [];

  renderBacklogFilters();
  renderBacklogList();
}

function renderBacklogFilters() {
  const filtersEl = document.getElementById('backlog-filters');
  const allTasks = [...backlogData.tasks, ...backlogData.completed];

  const counts = {};
  for (const t of allTasks) counts[t.status] = (counts[t.status] || 0) + 1;

  const filterOptions = [{ key: 'all', label: 'All', count: allTasks.length }];
  const statusOrder = ['in progress', 'in review', 'approved', 'awaiting approval', 'drafting', 'done'];
  for (const s of statusOrder) {
    if (counts[s]) {
      const cfg = STATUS_CONFIG[s] || { label: s, color: '#888' };
      filterOptions.push({ key: s, label: cfg.label, count: counts[s], color: cfg.color });
    }
  }

  let html = '';
  for (const f of filterOptions) {
    const active = activeBacklogFilter === f.key ? ' filter-active' : '';
    const dot = f.color ? `<span class="filter-dot" style="background:${f.color}"></span>` : '';
    html += `<button class="filter-pill${active}" data-filter="${escape(f.key)}">${dot}${escape(f.label)} <span class="filter-count">${f.count}</span></button>`;
  }

  filtersEl.innerHTML = html;

  filtersEl.querySelectorAll('.filter-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      activeBacklogFilter = btn.dataset.filter;
      filtersEl.querySelectorAll('.filter-pill').forEach(b => b.classList.remove('filter-active'));
      btn.classList.add('filter-active');
      renderBacklogList();
    });
  });
}

function renderBacklogList() {
  const list = document.getElementById('backlog-list');
  const allTasks = [...backlogData.tasks, ...backlogData.completed];

  const filtered = activeBacklogFilter === 'all'
    ? allTasks
    : allTasks.filter(t => t.status === activeBacklogFilter);

  if (!filtered.length) {
    list.innerHTML = '<div class="docs-loading">No tasks match this filter.</div>';
    return;
  }

  const statusOrder = { 'in progress': 0, 'in review': 1, 'approved': 2, 'awaiting approval': 3, 'drafting': 4, 'done': 5 };
  const sorted = [...filtered].sort((a, b) => {
    const so = (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9);
    if (so !== 0) return so;
    return b.id.localeCompare(a.id);
  });

  const OWNER_CONFIG = {
    kaspar:  { label: '⚙️ Kaspar', cls: 'owner-kaspar' },
    mira:    { label: '🌟 Mira',   cls: 'owner-mira' },
    shruti:  { label: '👤 Shruti', cls: 'owner-shruti' },
  };

  function renderCard(task) {
    const cfg = STATUS_CONFIG[task.status] || { color: '#888', label: task.status };
    const faded = task.status === 'done' ? ' faded' : '';
    const ownerCfg = task.owner ? OWNER_CONFIG[task.owner] : null;
    const ownerHtml = ownerCfg
      ? `<span class="owner-chip ${ownerCfg.cls}">${ownerCfg.label}</span>`
      : '';
    const prHtml = task.pr
      ? `<a class="pr-link" href="${escape(task.pr)}" target="_blank">🔗 PR</a>`
      : '';
    return `<div class="backlog-card${faded}">
      <div class="backlog-card-header">
        <span class="task-id">#${escape(task.id)}</span>
        <span class="task-title">${escape(task.title)}</span>
        <span class="status-badge" style="background:${cfg.color}">${escape(cfg.label)}</span>
      </div>
      ${ownerHtml || prHtml ? `<div class="task-meta-row">${ownerHtml}${prHtml}</div>` : ''}
      ${task.notes ? `<div class="task-notes">${escape(task.notes)}</div>` : ''}
      ${task.prd ? `<div class="prd-link-row"><a class="prd-link" href="#" data-prd="${escape(task.prd)}">📄 View PRD</a></div>` : ''}
      ${task.status === 'awaiting approval' ? `<div class="approve-row"><button class="approve-btn" data-id="${escape(task.id)}">✅ Approve</button></div>` : ''}
    </div>`;
  }

  list.innerHTML = sorted.map(renderCard).join('');

  list.querySelectorAll('.prd-link').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      const prdPath = a.dataset.prd;
      list.querySelectorAll('.backlog-card').forEach(c => c.classList.remove('active'));
      a.closest('.backlog-card').classList.add('active');
      loadBacklogPrd(a.dataset.prd);
    });
  });

  list.querySelectorAll('.approve-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Approving…';
      const res = await fetch('/api/backlog/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: btn.dataset.id, status: 'approved' }),
      });
      if (res.ok) {
        const data = await res.json();
        backlogData.tasks = data.tasks;
        backlogData.completed = data.completed;
        renderBacklogFilters();
        renderBacklogList();
      }
    });
  });
}

let currentPrdPath = null;

async function loadBacklogPrd(relPath) {
  currentPrdPath = relPath;
  const panel = document.getElementById('backlog-prd-panel');
  panel.innerHTML = '<div class="docs-loading">Loading…</div>';

  const res = await fetch(`/api/doc?path=${encodeURIComponent(relPath)}`);
  if (!res.ok) { panel.innerHTML = '<div class="docs-loading">PRD not found.</div>'; return; }

  const text = await res.text();
  renderPrdView(relPath, text);
}

function renderPrdView(relPath, text) {
  const panel = document.getElementById('backlog-prd-panel');
  const filename = relPath.split('/').pop().replace(/\.md$/, '');
  panel.innerHTML = `
    <div class="backlog-prd-header">
      <span>${escape(filename)}</span>
      <button class="prd-edit-btn" id="prd-edit-btn">✏️ Edit</button>
    </div>
    <div id="prd-view-body" class="docs-body">${renderMarkdown(text)}</div>
    <textarea id="prd-edit-body" class="prd-editor hidden">${escape(text)}</textarea>
    <div id="prd-save-row" class="prd-save-row hidden">
      <button id="prd-save-btn" class="prd-save-btn">💾 Save</button>
      <button id="prd-cancel-btn" class="prd-cancel-btn">Cancel</button>
      <span id="prd-save-status" class="prd-save-status"></span>
    </div>
  `;

  const editBtn = panel.querySelector('#prd-edit-btn');
  const viewBody = panel.querySelector('#prd-view-body');
  const editBody = panel.querySelector('#prd-edit-body');
  const saveRow = panel.querySelector('#prd-save-row');
  const saveBtn = panel.querySelector('#prd-save-btn');
  const cancelBtn = panel.querySelector('#prd-cancel-btn');
  const saveStatus = panel.querySelector('#prd-save-status');

  editBtn.addEventListener('click', () => {
    viewBody.classList.add('hidden');
    editBody.classList.remove('hidden');
    saveRow.classList.remove('hidden');
    editBtn.classList.add('hidden');
    editBody.focus();
  });

  cancelBtn.addEventListener('click', () => {
    viewBody.classList.remove('hidden');
    editBody.classList.add('hidden');
    saveRow.classList.add('hidden');
    editBtn.classList.remove('hidden');
  });

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    saveStatus.textContent = 'Saving…';
    const newText = editBody.value;
    const res = await fetch(`/api/doc?path=${encodeURIComponent(relPath)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: newText,
    });
    if (res.ok) {
      saveStatus.textContent = '✓ Saved';
      saveBtn.disabled = false;
      setTimeout(() => {
        viewBody.innerHTML = renderMarkdown(newText);
        viewBody.classList.remove('hidden');
        editBody.classList.add('hidden');
        saveRow.classList.add('hidden');
        editBtn.classList.remove('hidden');
        saveStatus.textContent = '';
      }, 800);
    } else {
      saveStatus.textContent = '❌ Save failed';
      saveBtn.disabled = false;
    }
  });
}

// ── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  setupTabs();
  setupAutoRefresh();
  setupTelegramToggles();
  loadChat(true);
});
