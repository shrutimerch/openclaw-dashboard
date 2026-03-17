// ──────────────────────────────────────────────
// State
// ──────────────────────────────────────────────
const API = '';  // relative — served from same origin
let sessions = [];
let currentSession = null;
let currentMessages = [];
let autoRefreshTimer = null;
let lastRefreshTime = null;
let interAgentCache = null;

// ──────────────────────────────────────────────
// Utils
// ──────────────────────────────────────────────
function relativeTime(ts) {
  if (!ts) return '—';
  const delta = Date.now() - new Date(ts).getTime();
  const s = Math.floor(delta / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return new Date(ts).toLocaleDateString();
}

function fmtTs(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString(undefined, {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
}

function fmtTokens(n) {
  if (!n) return '';
  if (n >= 1000000) return `${(n/1000000).toFixed(1)}M tok`;
  if (n >= 1000) return `${(n/1000).toFixed(1)}K tok`;
  return `${n} tok`;
}

function friendlyKey(key) {
  return key
    .replace(/^agent:(cto|ceo|main):/, '')
    .replace(/^telegram:direct:/, '📱 ')
    .replace(/^telegram:group:/, '👥 ')
    .replace(/^discord:direct:/, '💬 discord ')
    .replace(/^discord:channel:/, '#️⃣ ')
    .replace(/^slack:direct:/, '💬 slack ')
    .replace(/^subagent:/, '🤖 sub: ')
    .replace(/^main$/, '🏠 main');
}

function friendlySession(sessionKey) {
  if (!sessionKey) return null;
  if (sessionKey.includes(':telegram:direct:')) return '📱 Telegram DM';
  if (sessionKey.includes(':telegram:group:'))  return '👥 Telegram Group';
  if (sessionKey.includes(':webchat:') || sessionKey.includes(':main')) return '🌐 Webchat';
  if (sessionKey.includes(':discord:direct:'))  return '💬 Discord DM';
  if (sessionKey.includes(':discord:channel:')) return '#️⃣ Discord';
  if (sessionKey.includes(':slack:'))           return '💬 Slack';
  return friendlyKey(sessionKey);
}

function truncate(s, n = 120) {
  if (!s) return '';
  const str = typeof s === 'string' ? s : JSON.stringify(s);
  return str.length > n ? str.slice(0, n) + '…' : str;
}

function escape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractText(content) {
  let raw = '';
  if (Array.isArray(content)) {
    raw = content.filter(b => b.type === 'text').map(b => b.text).join('\n');
  } else if (typeof content === 'string') {
    raw = content;
  }
  // Strip leading timestamp prefix like "[Tue 2026-03-17 18:06 UTC] "
  return raw.replace(/^\[[\w\s\-:]+UTC\]\s*/m, '').trim();
}

// ──────────────────────────────────────────────
// API calls
// ──────────────────────────────────────────────
async function fetchSessions() {
  const r = await fetch(`${API}/api/sessions`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function fetchSession(agentId, sessionId) {
  const r = await fetch(`${API}/api/session/${agentId}/${sessionId}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function fetchInterAgent() {
  const r = await fetch(`${API}/api/convo/kaspar-mira`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// ──────────────────────────────────────────────
// Usage chips
// ──────────────────────────────────────────────
function renderUsageChips(usage) {
  if (!usage) return '';
  const chips = [];
  const inp  = usage.input        ?? usage.inputTokens  ?? 0;
  const out  = usage.output       ?? usage.outputTokens ?? 0;
  const cr   = usage.cacheRead    ?? 0;
  const cw   = usage.cacheWrite   ?? 0;
  const tot  = usage.totalTokens  ?? 0;

  if (inp > 0) chips.push(`<span class="uc uc-in">↑${fmtTokens(inp)}</span>`);
  if (out > 0) chips.push(`<span class="uc uc-out">↓${fmtTokens(out)}</span>`);
  if (cr  > 0) chips.push(`<span class="uc uc-cr">R${fmtTokens(cr)}</span>`);
  if (cw  > 0) chips.push(`<span class="uc uc-cw">W${fmtTokens(cw)}</span>`);

  if (tot > 0) {
    const pct = Math.round((tot / 200000) * 100);
    const color = pct >= 80 ? '#f85149' : pct >= 50 ? '#f0b429' : 'var(--text-2)';
    chips.push(`<span class="uc" style="color:${color}">${pct}%&nbsp;ctx</span>`);
  }

  const cost = usage.cost && usage.cost.total;
  if (cost > 0) {
    const costStr = cost < 0.01 ? `$${(cost * 1000).toFixed(2)}m` : `$${cost.toFixed(3)}`;
    chips.push(`<span class="uc uc-cost">${escape(costStr)}</span>`);
  }

  if (!chips.length) return '';
  return `<div class="usage-chips-row">${chips.join('')}</div>`;
}

// ──────────────────────────────────────────────
// Sidebar rendering
// ──────────────────────────────────────────────
function renderSidebar() {
  const search   = document.getElementById('sidebar-search').value.toLowerCase();
  const filterIA = document.getElementById('filter-inter-agent').checked;

  const filtered = sessions.filter(s => {
    if (filterIA && !s.hasInterAgent) return false;
    if (search && !s.sessionKey.toLowerCase().includes(search)) return false;
    return true;
  });

  const byAgent = {};
  for (const s of filtered) {
    if (!byAgent[s.agentId]) byAgent[s.agentId] = [];
    byAgent[s.agentId].push(s);
  }

  const list = document.getElementById('session-list');
  if (filtered.length === 0) {
    list.innerHTML = '<div style="padding:16px; text-align:center; color:var(--text-2); font-size:12px;">No sessions found</div>';
    return;
  }

  let html = '';
  for (const agentId of Object.keys(byAgent).sort()) {
    html += `<div class="agent-group">
      <div class="agent-group-header">
        <span class="agent-dot ${agentId}"></span>
        ${escape(agentId.toUpperCase())}
        <span style="color:var(--text-2); font-weight:400;">(${byAgent[agentId].length})</span>
      </div>`;
    for (const s of byAgent[agentId]) {
      const isActive = currentSession &&
        currentSession.sessionId === s.sessionId &&
        currentSession.agentId   === s.agentId;
      const ts     = s.updatedAt ? relativeTime(s.updatedAt) : '—';
      const tokens = fmtTokens(s.totalTokens);
      const iaFlag = s.hasInterAgent ? '<span class="badge inter-agent">🔗 IA</span>' : '';
      const channelBadge = s.lastChannel ? `<span class="badge channel">${escape(s.lastChannel)}</span>` : '';

      html += `<div class="session-item ${isActive ? 'active' : ''}"
          data-agent="${escape(s.agentId)}"
          data-session="${escape(s.sessionId)}"
          data-key="${escape(s.sessionKey)}"
          onclick="selectSession('${escape(s.agentId)}', '${escape(s.sessionId)}', '${escape(s.sessionKey)}')"
        >
        <div class="session-key">
          ${escape(friendlyKey(s.sessionKey))}
          ${iaFlag}
        </div>
        <div class="session-meta">
          <span>${ts}</span>
          ${tokens ? `<span>${tokens}</span>` : ''}
          ${channelBadge}
        </div>
      </div>`;
    }
    html += '</div>';
  }

  list.innerHTML = html;
}

// ──────────────────────────────────────────────
// Message content block rendering
// ──────────────────────────────────────────────
function renderContentBlock(block) {
  if (block.type === 'text') {
    return `<div class="text-block">${escape(block.text)}</div>`;
  }

  if (block.type === 'thinking') {
    return `<div class="thinking-block collapsible">
      <div class="collapsible-header thinking-header" onclick="toggleCollapsible(this)">
        <span class="collapsible-arrow">▶</span>
        💭 Thinking (${block.thinking ? block.thinking.length : 0} chars)
      </div>
      <div class="collapsible-body">${escape(block.thinking || '')}</div>
    </div>`;
  }

  if (block.type === 'toolCall') {
    const argsStr = typeof block.arguments === 'string'
      ? block.arguments
      : JSON.stringify(block.arguments, null, 2);
    return `<div class="tool-call-block collapsible">
      <div class="collapsible-header tool-call-header" onclick="toggleCollapsible(this)">
        <span class="collapsible-arrow">▶</span>
        🔧 <strong>${escape(block.name || 'tool')}</strong>
        <span style="color:var(--text-2); font-size:10px; margin-left:4px;">${escape(truncate(argsStr, 60))}</span>
      </div>
      <div class="collapsible-body">${escape(argsStr)}</div>
    </div>`;
  }

  if (block.type === 'toolResult') {
    const content = block.content || block.output || block.result || '';
    const contentStr = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
    return `<div class="tool-call-block collapsible">
      <div class="collapsible-header tool-result-header" onclick="toggleCollapsible(this)">
        <span class="collapsible-arrow">▶</span>
        📤 Result
        <span style="color:var(--text-2); font-size:10px; margin-left:4px;">${escape(truncate(contentStr, 60))}</span>
      </div>
      <div class="collapsible-body">${escape(contentStr)}</div>
    </div>`;
  }

  // Fallback
  return `<div class="text-block" style="color:var(--text-2); font-size:11px; font-family:var(--font-mono);">${escape(JSON.stringify(block, null, 2))}</div>`;
}

function renderMessage(entry) {
  if (entry.type !== 'message') return '';
  const msg = entry.message;
  if (!msg) return '';

  const role = msg.role || 'unknown';
  const ts = entry.timestamp || '';
  const isInterAgent = msg.provenance && msg.provenance.kind === 'inter_session';
  const filterIA = document.getElementById('filter-ia-thread').checked;
  if (filterIA && !isInterAgent) return '';

  const provenance = msg.provenance || {};
  const wrapperClass = ['msg-wrapper', role, isInterAgent ? 'inter-agent' : ''].filter(Boolean).join(' ');

  let roleLabel = role;
  if (role === 'user')       roleLabel = '👤 User';
  else if (role === 'assistant') roleLabel = '🤖 Assistant';
  else if (role === 'toolResult') roleLabel = '📤 Tool Result';

  const model = msg.model ? `<span style="font-family:var(--font-mono)">${escape(msg.model)}</span>` : '';
  const usageRow = msg.usage && (msg.usage.totalTokens || msg.usage.input || msg.usage.inputTokens)
    ? renderUsageChips(msg.usage) : '';

  let iaBadge = '';
  if (isInterAgent) {
    const src  = provenance.sourceSessionKey || provenance.sourceChannel || 'unknown';
    const tool = provenance.sourceTool ? ` via ${escape(provenance.sourceTool)}` : '';
    iaBadge = `<span class="inter-agent-badge">📨 from ${escape(src)}${tool}</span>`;
  }

  const content  = Array.isArray(msg.content) ? msg.content : [];
  let bodyHtml   = content.map(renderContentBlock).join('');
  if (!bodyHtml && msg.content) {
    if (typeof msg.content === 'string') {
      bodyHtml = `<div class="text-block">${escape(msg.content)}</div>`;
    }
  }

  return `<div class="${wrapperClass}">
    <div class="msg-role-label">
      ${roleLabel}
      ${model}
      ${iaBadge}
    </div>
    <div class="msg-bubble">
      <div class="msg-ts" title="${escape(ts)}">${fmtTs(ts)}</div>
      ${bodyHtml || '<span style="color:var(--text-2); font-size:11px;">(empty)</span>'}
    </div>
    ${usageRow ? `<div style="padding:2px 0 0 4px;">${usageRow}</div>` : ''}
  </div>`;
}

function renderMessages(messages) {
  const container = document.getElementById('messages');
  const filterIA  = document.getElementById('filter-ia-thread').checked;

  let filtered = messages.filter(e => e.type === 'message');
  if (filterIA) {
    filtered = filtered.filter(e => e.message && e.message.provenance && e.message.provenance.kind === 'inter_session');
  }

  if (filtered.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:40px; color:var(--text-2); font-size:13px;">No messages to display</div>';
    return;
  }

  let lastDate = null;
  let html = '';
  for (const entry of filtered) {
    const d = entry.timestamp ? new Date(entry.timestamp).toLocaleDateString() : null;
    if (d && d !== lastDate) {
      html += `<div class="date-divider">${escape(d)}</div>`;
      lastDate = d;
    }
    html += renderMessage(entry);
  }
  container.innerHTML = html;
  requestAnimationFrame(() => { container.scrollTop = container.scrollHeight; });
}

// ──────────────────────────────────────────────
// Session selection
// ──────────────────────────────────────────────
async function selectSession(agentId, sessionId, sessionKey) {
  currentSession = { agentId, sessionId, sessionKey };
  renderSidebar();

  const header     = document.getElementById('thread-header');
  const messagesEl = document.getElementById('messages');
  const emptyState = document.getElementById('empty-state');

  header.style.display     = '';
  emptyState.style.display = 'none';
  messagesEl.style.display = 'flex';
  messagesEl.innerHTML = '<div style="text-align:center; padding:40px; color:var(--text-2);"><span class="loading-spinner"></span> Loading messages…</div>';

  document.getElementById('thread-title').textContent = friendlyKey(sessionKey);
  document.getElementById('thread-agent').textContent = `Agent: ${agentId}`;

  try {
    const messages = await fetchSession(agentId, sessionId);
    currentMessages = messages;

    const msgEntries = messages.filter(e => e.type === 'message');
    let totalTok = 0, iaCount = 0;
    for (const e of msgEntries) {
      if (e.message && e.message.usage && e.message.usage.totalTokens) totalTok += e.message.usage.totalTokens;
      if (e.message && e.message.provenance && e.message.provenance.kind === 'inter_session') iaCount++;
    }

    document.getElementById('thread-tokens').textContent    = fmtTokens(totalTok) || '';
    document.getElementById('thread-msg-count').textContent =
      `${msgEntries.length} messages${iaCount ? ` · ${iaCount} inter-agent` : ''}`;

    renderMessages(messages);
  } catch (e) {
    messagesEl.innerHTML = `<div class="error-banner">Failed to load messages: ${escape(e.message)}</div>`;
  }
}

// ──────────────────────────────────────────────
// Inter-agent chat view
// ──────────────────────────────────────────────
function resolveAgent(entry) {
  const direction = entry._direction;
  const agentId   = entry._agentId;

  if (direction === 'outbound') {
    if (agentId === 'cto') return { id: 'kaspar', name: 'Kaspar', emoji: '⚙️' };
    if (agentId === 'ceo') return { id: 'mira',   name: 'Mira',   emoji: '🌟' };
  }
  if (direction === 'inbound') {
    if (agentId === 'cto') return { id: 'mira',   name: 'Mira',   emoji: '🌟' };
    if (agentId === 'ceo') return { id: 'kaspar', name: 'Kaspar', emoji: '⚙️' };
  }

  // Legacy fallback
  const prov   = (entry.message && entry.message.provenance) || {};
  const srcKey = prov.sourceSessionKey || '';
  if (srcKey.includes(':cto:')) return { id: 'kaspar', name: 'Kaspar', emoji: '⚙️' };
  if (srcKey.includes(':ceo:') || srcKey.startsWith('agent:main')) return { id: 'mira', name: 'Mira', emoji: '🌟' };
  if (agentId === 'cto') return { id: 'mira',   name: 'Mira',   emoji: '🌟' };
  if (agentId === 'ceo') return { id: 'kaspar', name: 'Kaspar', emoji: '⚙️' };
  return { id: 'unknown', name: 'Unknown', emoji: '🤖' };
}

async function loadInterAgentView() {
  const countEl   = document.getElementById('inter-agent-count');
  const container = document.getElementById('inter-agent-messages');
  countEl.className = 'loading-spinner';
  countEl.textContent = '';

  try {
    const messages = await fetchInterAgent();
    interAgentCache = messages;
    countEl.className   = '';
    countEl.textContent = `${messages.length} messages`;
    renderInterAgentChat(messages);
  } catch (e) {
    countEl.className   = '';
    countEl.textContent = 'Error';
    container.innerHTML = `<div class="error-banner">Failed to load inter-agent messages: ${escape(e.message)}</div>`;
  }
}

function renderInterAgentChat(messages) {
  const container = document.getElementById('inter-agent-messages');

  const filtered = messages.filter(entry => {
    const text = extractText(entry.message && entry.message.content).trim();
    if (!text) return false;
    if (/^(ANNOUNCE_SKIP|HEARTBEAT_OK|NO_REPLY)$/i.test(text)) return false;
    if (/agent.to.agent announce step/i.test(text)) return false;
    if (/^Read HEARTBEAT\.md/i.test(text)) return false;
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:60px; color:var(--text-2); font-size:13px;">No messages in this conversation yet</div>';
    return;
  }

  let html = '';
  let lastDate = null;

  for (const entry of filtered) {
    const agent = resolveAgent(entry);
    const text  = extractText(entry.message && entry.message.content);
    const ts    = entry.timestamp ? new Date(entry.timestamp) : null;

    const dateStr = ts ? ts.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }) : null;
    if (dateStr && dateStr !== lastDate) {
      html += `<div class="chat-date-divider">${escape(dateStr)}</div>`;
      lastDate = dateStr;
    }

    const timeStr    = ts ? ts.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
    const sessionRef = entry._agentId && entry._sessionId
      ? `<span class="ia-session-link" onclick="switchToSession('${escape(entry._agentId)}', '${escape(entry._sessionId)}', '${escape(entry._sessionKey || '')}')">${escape(friendlySession(entry._sessionKey) || entry._agentId)}</span>`
      : '';

    const content = (entry.message && entry.message.content) || [];
    const thinkingBlocks = Array.isArray(content)
      ? content.filter(b => b.type === 'thinking' && b.thinking)
      : [];
    let thinkingInline = '';
    if (thinkingBlocks.length > 0) {
      const combined = thinkingBlocks.map(b => b.thinking).join('\n\n---\n\n');
      thinkingInline = `<div class="collapsible chat-thinking-inline">
        <div class="collapsible-header thinking-header" onclick="toggleCollapsible(this)">
          <span class="collapsible-arrow">▶</span>
          💭 <span style="font-size:10px;">${combined.length} chars</span>
        </div>
        <div class="collapsible-body">${escape(combined)}</div>
      </div>`;
    }

    const usage       = entry.message && entry.message.usage;
    const usageInline = usage && (usage.totalTokens || usage.input) ? renderUsageChips(usage) : '';

    html += `<div class="chat-msg">
      <div class="chat-msg-header">
        <span class="chat-avatar">${agent.emoji}</span>
        <span class="chat-sender-name ${agent.id}">${escape(agent.name)}</span>
        <span class="chat-ts">${escape(timeStr)}</span>
        ${sessionRef ? `<span class="chat-session-ref-inline">🔗 ${sessionRef}</span>` : ''}
        ${thinkingInline}
        ${usageInline}
      </div>
      <div class="chat-bubble ${agent.id}">${escape(text)}</div>
    </div>`;
  }

  container.innerHTML = html;
  requestAnimationFrame(() => { container.scrollTop = container.scrollHeight; });
}

function switchToSession(agentId, sessionId, sessionKey) {
  setTab('sessions');
  selectSession(agentId, sessionId, sessionKey);
}

// ──────────────────────────────────────────────
// Load sessions
// ──────────────────────────────────────────────
async function loadSessions() {
  const list   = document.getElementById('session-list');
  const status = document.getElementById('refresh-status');
  status.textContent = '⟳';

  try {
    sessions = await fetchSessions();
    lastRefreshTime = Date.now();
    status.textContent = `Updated ${relativeTime(lastRefreshTime)}`;
    renderSidebar();

    if (currentSession) {
      const found = sessions.find(
        s => s.agentId === currentSession.agentId && s.sessionId === currentSession.sessionId
      );
      if (found) {
        try {
          const messages = await fetchSession(currentSession.agentId, currentSession.sessionId);
          currentMessages = messages;
          renderMessages(messages);
        } catch (_) {}
      }
    }
  } catch (e) {
    list.innerHTML = `<div class="error-banner">Failed to load sessions: ${escape(e.message)}</div>`;
    status.textContent = '✗ Error';
  }
}

// ──────────────────────────────────────────────
// Tab switching
// ──────────────────────────────────────────────
function setTab(name) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));

  if (name === 'sessions') {
    document.getElementById('sessions-view').classList.add('active');
    document.getElementById('sidebar').style.display  = '';
    document.getElementById('resizer').style.display  = '';
  } else if (name === 'inter-agent') {
    document.getElementById('inter-agent-view').classList.add('active');
    document.getElementById('sidebar').style.display  = 'none';
    document.getElementById('resizer').style.display  = 'none';
    loadInterAgentView();
  }
}

// ──────────────────────────────────────────────
// Collapsible toggle
// ──────────────────────────────────────────────
function toggleCollapsible(header) {
  header.closest('.collapsible').classList.toggle('open');
}

// ──────────────────────────────────────────────
// Auto-refresh
// ──────────────────────────────────────────────
function setupAutoRefresh() {
  const checkbox = document.getElementById('auto-refresh');
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) {
      autoRefreshTimer = setInterval(() => {
        loadSessions();
        const iaView = document.getElementById('inter-agent-view');
        if (iaView.classList.contains('active')) loadInterAgentView();
      }, 10000);
    } else {
      clearInterval(autoRefreshTimer);
    }
  });
}

// ──────────────────────────────────────────────
// Sidebar resizer
// ──────────────────────────────────────────────
function setupResizer() {
  const resizer  = document.getElementById('resizer');
  const sidebar  = document.getElementById('sidebar');
  let dragging   = false;
  let startX, startWidth;

  resizer.addEventListener('mousedown', e => {
    dragging   = true;
    startX     = e.clientX;
    startWidth = sidebar.offsetWidth;
    resizer.classList.add('dragging');
    document.body.style.cursor     = 'col-resize';
    document.body.style.userSelect = 'none';
  });

  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    const newWidth = Math.max(180, Math.min(500, startWidth + (e.clientX - startX)));
    sidebar.style.width = `${newWidth}px`;
  });

  document.addEventListener('mouseup', () => {
    dragging = false;
    resizer.classList.remove('dragging');
    document.body.style.cursor     = '';
    document.body.style.userSelect = '';
  });
}

// ──────────────────────────────────────────────
// Init
// ──────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
  });

  document.getElementById('refresh-btn').addEventListener('click', loadSessions);
  document.getElementById('sidebar-search').addEventListener('input', renderSidebar);
  document.getElementById('filter-inter-agent').addEventListener('change', renderSidebar);
  document.getElementById('filter-ia-thread').addEventListener('change', () => {
    if (currentMessages.length) renderMessages(currentMessages);
  });
  document.getElementById('convo-filter').addEventListener('change', () => {
    if (interAgentCache) renderInterAgentChat(interAgentCache);
  });

  setupAutoRefresh();
  setupResizer();
  loadSessions();
});
