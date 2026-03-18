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
  if (docsLoaded) return;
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

// ── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  setupTabs();
  setupAutoRefresh();
  setupTelegramToggles();
  loadChat(true);
});
