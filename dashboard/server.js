#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const PORT = 7891;

const SESSIONS = {
  cto: '/root/.openclaw/agents/cto/sessions',
  ceo: '/root/.openclaw/agents/ceo/sessions',
};

// ── Data ─────────────────────────────────────────────────────────────────────

function getSessionFile(agentId, sessionKey) {
  const indexPath = path.join(SESSIONS[agentId], 'sessions.json');
  try {
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    return index[sessionKey]?.sessionFile || null;
  } catch { return null; }
}

async function parseJSONL(filePath) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(filePath)) return resolve([]);
    const lines = [];
    const rl = readline.createInterface({ input: fs.createReadStream(filePath), crlfDelay: Infinity });
    rl.on('line', line => { try { if (line.trim()) lines.push(JSON.parse(line)); } catch {} });
    rl.on('close', () => resolve(lines));
    rl.on('error', reject);
  });
}

function extractText(content) {
  const blocks = Array.isArray(content) ? content : [];
  return blocks
    .filter(b => b.type === 'text' && b.text?.trim())
    .map(b => b.text)
    .join('\n')
    .replace(/^\[[\w\s\-:,]+UTC\]\s*/m, '')
    .replace(/^\[\[\s*reply_to[^\]]*\]\]\s*/i, '')
    .trim();
}

function extractThinking(content) {
  const blocks = Array.isArray(content) ? content : [];
  const thoughts = blocks.filter(b => b.type === 'thinking' && b.thinking?.trim()).map(b => b.thinking.trim());
  return thoughts.length ? thoughts.join('\n\n') : null;
}

function shouldSkip(text) {
  const t = text.trim();
  if (!t) return true;
  // Pure system internals — not real messages between agents
  if (/^agent.to.agent announce step$/i.test(t)) return true;
  if (/^Read HEARTBEAT\.md/i.test(t)) return true;
  if (/^OpenClaw runtime context/i.test(t)) return true;
  return false;
}

function findPrecedingThinking(entries, i) {
  // Walk backwards from i, skipping toolResult entries, to find the nearest thinking block
  for (let j = i - 1; j >= Math.max(0, i - 10); j--) {
    const prev = entries[j];
    // skip non-message entries (e.g. toolResult type entries are represented as messages with role toolResult)
    if (prev.type !== 'message') continue;
    const role = prev.message?.role;
    // stop if we hit a user turn (crossed a turn boundary)
    if (role === 'user') break;
    const pb = Array.isArray(prev.message?.content) ? prev.message.content : [];
    const t = extractThinking(pb);
    if (t) return t;
  }
  return null;
}

function buildSendIndex(entries) {
  // Map message text -> { usage, thinking }, for sessions_send calls in a session.
  // Thinking may be in the same message OR in a preceding assistant message (possibly separated by toolResult entries).
  const index = new Map();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.type !== 'message') continue;
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];

    let thinking = extractThinking(blocks) || findPrecedingThinking(entries, i);

    for (const b of blocks) {
      if (b.type !== 'toolCall' || b.name !== 'sessions_send') continue;
      let args = b.arguments || {};
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch {} }
      const text = (args.message || '').replace(/^\[[\w\s\-:,]+UTC\]\s*/m, '').trim();
      if (text) index.set(text, { usage: e.message?.usage || null, thinking });
    }
  }
  return index;
}

async function getConvo() {
  const ceoFile = getSessionFile('ceo', 'agent:ceo:telegram:direct:6597377344');
  const ctoFile = getSessionFile('cto', 'agent:cto:main');

  const messages = [];

  // Pre-index Kaspar's outbound messages across ALL CTO session files (including reset/archived).
  // Two paths: sessions_send tool calls, and direct assistant text replies (e.g. Telegram responses).
  const kasparSendIndex = new Map();
  const ctoSessionDir = SESSIONS['cto'];
  let allCtoFiles = [];
  try {
    allCtoFiles = fs.readdirSync(ctoSessionDir)
      .filter(f => f.endsWith('.jsonl') || f.includes('.jsonl.reset') || f.includes('.jsonl.deleted'))
      .map(f => path.join(ctoSessionDir, f));
  } catch {}

  function mergeIntoIndex(key, val) {
    const existing = kasparSendIndex.get(key);
    if (!existing || (!existing.thinking && val.thinking) || (!existing.usage && val.usage)) {
      kasparSendIndex.set(key, val);
    }
  }

  for (const f of allCtoFiles) {
    const entries = await parseJSONL(f);
    // Path 1: sessions_send tool calls
    for (const [k, v] of buildSendIndex(entries)) mergeIntoIndex(k, v);

    // Path 2: direct assistant text responses (e.g. replies delivered outside sessions_send).
    // Index all assistant turns — the thinking here is always in the context of messaging Mira,
    // even if the message text superficially sounds like it's for Shruti (e.g. "Hey Shruti! 👋"
    // sent to Mira = Kaspar relaying a greeting to Mira on Shruti's behalf).
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.type !== 'message' || e.message?.role !== 'assistant') continue;
      const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
      const hasSend = blocks.some(b => b.type === 'toolCall' && b.name === 'sessions_send');
      if (hasSend) continue; // already handled in buildSendIndex
      const text = extractText(e.message.content);
      if (!text || shouldSkip(text)) continue;
      const thinking = extractThinking(blocks) || findPrecedingThinking(entries, i);
      mergeIntoIndex(text, { usage: e.message?.usage || null, thinking });
    }
  }

  if (ceoFile) {
    const entries = await parseJSONL(ceoFile);

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.type !== 'message') continue;
      const role = e.message?.role;
      const content = e.message?.content || [];
      const blocks = Array.isArray(content) ? content : [];

      // Mira → Kaspar: sessions_send tool call in an assistant turn
      if (role === 'assistant') {
        const thinking = extractThinking(blocks);
        for (const b of blocks) {
          if (b.type !== 'toolCall' || b.name !== 'sessions_send') continue;
          let args = b.arguments || {};
          if (typeof args === 'string') { try { args = JSON.parse(args); } catch {} }
          const text = (args.message || '').replace(/^\[[\w\s\-:,]+UTC\]\s*/m, '').trim();
          if (!shouldSkip(text)) {
            messages.push({ sender: 'mira', text, thinking, timestamp: e.timestamp, usage: e.message?.usage || null });
          }
        }
      }

      // Kaspar → Mira: inter_session user message arriving in CEO session
      if (role === 'user' && e.message?.provenance?.kind === 'inter_session') {
        const textBlocks = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
        const text = textBlocks.replace(/^\[[\w\s\-:,]+UTC\]\s*/m, '').replace(/^\[\[\s*reply_to[^\]]*\]\]\s*/i, '').trim();
        if (!shouldSkip(text)) {
          const hit = kasparSendIndex.get(text) || null;
          messages.push({ sender: 'kaspar', text, thinking: hit?.thinking || null, timestamp: e.timestamp, usage: hit?.usage || null });
        }

        // Mira's reply = next assistant turn (before next user message)
        for (let j = i + 1; j < entries.length; j++) {
          const next = entries[j];
          if (next.type !== 'message') continue;
          if (next.message?.role === 'user') break;
          if (next.message?.role === 'assistant') {
            const nextContent = Array.isArray(next.message.content) ? next.message.content : [];
            const replyText = nextContent.filter(b => b.type === 'text').map(b => b.text).join('\n')
              .replace(/^\[\[\s*reply_to[^\]]*\]\]\s*/i, '').trim();
            if (!shouldSkip(replyText)) {
              const replyThinking = extractThinking(nextContent);
              messages.push({ sender: 'mira', text: replyText, thinking: replyThinking, timestamp: next.timestamp, usage: next.message?.usage || null });
            }
            break;
          }
        }
      }
    }
  }

  // Kaspar-initiated messages (sessions_send from CTO main session not already captured above)
  if (ctoFile) {
    const entries = await parseJSONL(ctoFile);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.type !== 'message') continue;
      const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
      const thinking = extractThinking(blocks) || findPrecedingThinking(entries, i);
      for (const b of blocks) {
        if (b.type !== 'toolCall' || b.name !== 'sessions_send') continue;
        let args = b.arguments || {};
        if (typeof args === 'string') { try { args = JSON.parse(args); } catch {} }
        const text = (args.message || '').replace(/^\[[\w\s\-:,]+UTC\]\s*/m, '').trim();
        if (!shouldSkip(text)) {
          messages.push({ sender: 'kaspar', text, thinking, timestamp: e.timestamp, usage: e.message?.usage || null });
        }
      }
    }
  }

  messages.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  return messages;
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

// ── Telegram conversation builder ─────────────────────────────────────────────

async function getTelegramConvo(agentId) {
  // Returns Shruti↔Agent messages from the active Telegram direct session
  const sessionKey = `agent:${agentId}:telegram:direct:6597377344`;
  const sessionFile = getSessionFile(agentId, sessionKey);
  if (!sessionFile) return [];

  const entries = await parseJSONL(sessionFile);
  const messages = [];

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.type !== 'message') continue;
    const role = e.message?.role;
    const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
    const prov = e.message?.provenance?.kind;

    // Skip inter_session relays, tool results, system messages
    if (prov === 'inter_session') continue;
    if (role !== 'user' && role !== 'assistant') continue;

    if (role === 'user') {
      // Extract Shruti's actual message — strip the metadata envelope.
      // The real message is the last non-empty paragraph after the metadata JSON blocks.
      const rawText = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
      // Remove the Conversation info block (```json ... ```)
      let text = rawText
        .replace(/Conversation info \(untrusted metadata\):\s*```json[\s\S]*?```/g, '')
        .replace(/Sender \(untrusted metadata\):\s*```json[\s\S]*?```/g, '')
        .replace(/^\[[\w\s\-:,]+UTC\]\s*/m, '')
        .trim();
      if (!text || shouldSkip(text)) continue;
      // Skip OpenClaw system injections
      if (/^A new session was started/i.test(text)) continue;
      if (/^Read HEARTBEAT/i.test(text)) continue;
      if (/^OpenClaw runtime context/i.test(text)) continue;
      messages.push({ sender: 'shruti', text, timestamp: e.timestamp, usage: null, thinking: null });
    }

    if (role === 'assistant') {
      const text = extractText(e.message.content);
      if (!text || shouldSkip(text)) continue;
      if (/^✅ New session started/i.test(text)) continue;
      if (/^HEARTBEAT_OK/i.test(text)) continue;
      if (/^NO_REPLY/i.test(text)) continue;
      if (/^ANNOUNCE_SKIP/i.test(text)) continue;
      const thinking = extractThinking(blocks) || findPrecedingThinking(entries, i);
      messages.push({ sender: agentId, text, timestamp: e.timestamp, usage: e.message?.usage || null, thinking });
    }
  }

  return messages;
}

const SHARED_DOCS = '/root/.openclaw/shared-docs';
const DOCS_EXCLUDE = ['node_modules', '.git'];

function listDocs() {
  const results = [];
  function walk(dir, relDir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (DOCS_EXCLUDE.some(x => e.name === x)) continue;
      const relPath = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), relPath);
      else if (e.name.endsWith('.md')) results.push(relPath);
    }
  }
  walk(SHARED_DOCS, '');
  return results;
}

const STATIC = {
  '/':           { file: path.join(__dirname, 'index.html'), mime: 'text/html; charset=utf-8' },
  '/style.css':  { file: path.join(__dirname, 'style.css'),  mime: 'text/css; charset=utf-8' },
  '/app.js':     { file: path.join(__dirname, 'app.js'),     mime: 'application/javascript; charset=utf-8' },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  res.setHeader('Access-Control-Allow-Origin', '*');

  if (STATIC[url.pathname]) {
    const { file, mime } = STATIC[url.pathname];
    try {
      res.writeHead(200, { 'Content-Type': mime });
      res.end(fs.readFileSync(file, 'utf8'));
    } catch {
      res.writeHead(404); res.end('Not found');
    }
    return;
  }

  if (url.pathname === '/api/convo') {
    try {
      const data = await getConvo();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/telegram') {
    const agent = url.searchParams.get('agent') || 'cto';
    try {
      const data = await getTelegramConvo(agent);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (url.pathname === '/api/docs') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(listDocs()));
    return;
  }

  if (url.pathname === '/api/backlog') {
    const backlogPath = path.join(SHARED_DOCS, 'crux/BACKLOG.json');
    const completedPath = path.join(SHARED_DOCS, 'crux/COMPLETED.json');
    try {
      const backlog = JSON.parse(fs.readFileSync(backlogPath, 'utf8'));
      let completed = { tasks: [] };
      try { completed = JSON.parse(fs.readFileSync(completedPath, 'utf8')); } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tasks: backlog.tasks, completed: completed.tasks }));
    } catch {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tasks: [], completed: [] }));
    }
    return;
  }

  if (url.pathname === '/api/doc' && req.method === 'GET') {
    const relPath = url.searchParams.get('path') || '';
    const safe = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(SHARED_DOCS, safe);
    if (!full.startsWith(SHARED_DOCS)) { res.writeHead(403); res.end('Forbidden'); return; }
    try {
      const content = fs.readFileSync(full, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(content);
    } catch {
      res.writeHead(404); res.end('Not found');
    }
    return;
  }

  if (url.pathname === '/api/doc' && req.method === 'POST') {
    const relPath = url.searchParams.get('path') || '';
    const safe = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(SHARED_DOCS, safe);
    if (!full.startsWith(SHARED_DOCS) || !full.endsWith('.md')) { res.writeHead(403); res.end('Forbidden'); return; }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        fs.writeFileSync(full, body, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (url.pathname === '/api/backlog/update' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { id, status } = JSON.parse(body);
        if (!id || !status) { res.writeHead(400); res.end('Missing id or status'); return; }

        const backlogPath = path.join(SHARED_DOCS, 'crux/BACKLOG.json');
        const completedPath = path.join(SHARED_DOCS, 'crux/COMPLETED.json');
        const backlog = JSON.parse(fs.readFileSync(backlogPath, 'utf8'));
        const completed = JSON.parse(fs.readFileSync(completedPath, 'utf8'));

        if (status === 'done') {
          // Move from backlog → completed
          const idx = backlog.tasks.findIndex(t => t.id === id);
          if (idx !== -1) {
            const [task] = backlog.tasks.splice(idx, 1);
            task.status = 'done';
            completed.tasks.unshift(task);
            fs.writeFileSync(backlogPath, JSON.stringify(backlog, null, 2) + '\n', 'utf8');
            fs.writeFileSync(completedPath, JSON.stringify(completed, null, 2) + '\n', 'utf8');
          }
        } else {
          // Update status in backlog
          const task = backlog.tasks.find(t => t.id === id);
          if (task) {
            task.status = status;
            // Auto-assign owner based on status
            if (status === 'approved') task.owner = 'kaspar';
            if (status === 'in progress') task.owner = 'kaspar';
            if (status === 'in review') task.owner = 'mira';
            fs.writeFileSync(backlogPath, JSON.stringify(backlog, null, 2) + '\n', 'utf8');
          }
        }

        // Return fresh data
        const freshBacklog = JSON.parse(fs.readFileSync(backlogPath, 'utf8'));
        const freshCompleted = JSON.parse(fs.readFileSync(completedPath, 'utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, tasks: freshBacklog.tasks, completed: freshCompleted.tasks }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  res.writeHead(404); res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Dashboard running at http://localhost:${PORT}`);
});
