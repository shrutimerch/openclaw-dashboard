#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const PORT = 7891;

const AGENT_DIRS = {
  cto: '/root/.openclaw/agents/cto/sessions',
  ceo: '/root/.openclaw/agents/ceo/sessions',
};

const DASHBOARD_HTML = path.join(__dirname, 'index.html');

function setCORSHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJSON(res, data, status = 200) {
  setCORSHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function sendError(res, msg, status = 500) {
  sendJSON(res, { error: msg }, status);
}

// Read sessions.json for a given agent, return array of session objects with agentId added
function readSessionsIndex(agentId) {
  const sessionsFile = path.join(AGENT_DIRS[agentId], 'sessions.json');
  try {
    const raw = fs.readFileSync(sessionsFile, 'utf8');
    const index = JSON.parse(raw);
    return Object.entries(index).map(([sessionKey, data]) => ({
      agentId,
      sessionKey,
      sessionId: data.sessionId,
      updatedAt: data.updatedAt,
      chatType: data.chatType,
      lastChannel: data.lastChannel,
      sessionFile: data.sessionFile,
      // compute token totals and inter-agent flag lazily (or pass raw)
    }));
  } catch (e) {
    console.error(`Failed to read sessions for ${agentId}:`, e.message);
    return [];
  }
}

// Parse JSONL file into array of message objects
async function parseJSONL(filePath) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(filePath)) {
      return resolve([]);
    }
    const lines = [];
    const rl = readline.createInterface({
      input: fs.createReadStream(filePath),
      crlfDelay: Infinity,
    });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        lines.push(JSON.parse(trimmed));
      } catch (_) {
        // skip malformed lines
      }
    });
    rl.on('close', () => resolve(lines));
    rl.on('error', reject);
  });
}

// Compute quick stats from JSONL for session list enrichment
async function enrichSession(session) {
  const messages = await parseJSONL(session.sessionFile);
  let totalTokens = 0;
  let hasInterAgent = false;
  let messageCount = 0;
  for (const entry of messages) {
    if (entry.type !== 'message') continue;
    messageCount++;
    const usage = entry.message && entry.message.usage;
    if (usage && usage.totalTokens) totalTokens += usage.totalTokens;
    if (entry.message && entry.message.provenance && entry.message.provenance.kind === 'inter_session') {
      hasInterAgent = true;
    }
  }
  return { ...session, totalTokens, hasInterAgent, messageCount };
}

const router = async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    setCORSHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  // Serve static assets
  const staticFiles = {
    '/style.css': { file: path.join(__dirname, 'style.css'), mime: 'text/css; charset=utf-8' },
    '/app.js':    { file: path.join(__dirname, 'app.js'),    mime: 'application/javascript; charset=utf-8' },
  };
  if (staticFiles[pathname]) {
    try {
      const content = fs.readFileSync(staticFiles[pathname].file, 'utf8');
      res.writeHead(200, { 'Content-Type': staticFiles[pathname].mime });
      res.end(content);
    } catch (e) {
      sendError(res, `${pathname} not found`, 404);
    }
    return;
  }

  // Serve dashboard HTML
  if (pathname === '/' || pathname === '/index.html') {
    try {
      const html = fs.readFileSync(DASHBOARD_HTML, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch (e) {
      sendError(res, 'Dashboard HTML not found', 404);
    }
    return;
  }

  // GET /api/sessions — merged list from cto + ceo
  if (pathname === '/api/sessions' && req.method === 'GET') {
    const allSessions = [];
    for (const agentId of Object.keys(AGENT_DIRS)) {
      const sessions = readSessionsIndex(agentId);
      for (const s of sessions) {
        try {
          const enriched = await enrichSession(s);
          allSessions.push(enriched);
        } catch (e) {
          allSessions.push(s);
        }
      }
    }
    allSessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    sendJSON(res, allSessions);
    return;
  }

  // GET /api/session/:agentId/:sessionId — messages for a session
  const sessionMatch = pathname.match(/^\/api\/session\/([^/]+)\/([^/]+)$/);
  if (sessionMatch && req.method === 'GET') {
    const [, agentId, sessionId] = sessionMatch;
    if (!AGENT_DIRS[agentId]) {
      sendError(res, 'Unknown agentId', 400);
      return;
    }
    const filePath = path.join(AGENT_DIRS[agentId], `${sessionId}.jsonl`);
    // Validate path is within allowed dir
    const resolved = path.resolve(filePath);
    const allowed = path.resolve(AGENT_DIRS[agentId]);
    if (!resolved.startsWith(allowed)) {
      sendError(res, 'Forbidden', 403);
      return;
    }
    try {
      const messages = await parseJSONL(resolved);
      sendJSON(res, messages);
    } catch (e) {
      sendError(res, `Failed to read session: ${e.message}`);
    }
    return;
  }

  // GET /api/convo/kaspar-mira — stitched back-and-forth between the two agents
  if (pathname === '/api/convo/kaspar-mira' && req.method === 'GET') {
    // Load full sessions for both agents' primary telegram sessions
    const sessionsIndex = {};
    for (const agentId of Object.keys(AGENT_DIRS)) {
      const sessions = readSessionsIndex(agentId);
      for (const s of sessions) sessionsIndex[s.sessionKey] = s;
    }

    // Collect messages from both telegram direct sessions
    const targetSessions = [
      { agentId: 'cto', sessionKey: 'agent:cto:telegram:direct:6597377344' },
      { agentId: 'ceo', sessionKey: 'agent:ceo:telegram:direct:6597377344' },
    ];

    const result = [];

    for (const target of targetSessions) {
      const session = sessionsIndex[target.sessionKey];
      if (!session) continue;
      const messages = await parseJSONL(session.sessionFile);

      // Find inter-agent user messages and the assistant replies that follow them
      let i = 0;
      while (i < messages.length) {
        const entry = messages[i];
        if (
          entry.type === 'message' &&
          entry.message &&
          entry.message.role === 'user' &&
          entry.message.provenance &&
          entry.message.provenance.kind === 'inter_session'
        ) {
          // This is an inbound inter-agent message — add it
          result.push({ ...entry, _agentId: target.agentId, _sessionKey: target.sessionKey, _sessionId: session.sessionId, _direction: 'inbound' });

              // Find the next assistant message in this session (the reply)
          let j = i + 1;
          while (j < messages.length) {
            const next = messages[j];
            if (next.type === 'message' && next.message && next.message.role === 'assistant') {
              // Check it has actual text content (not just tool calls)
              const content = next.message.content || [];
              const hasText = Array.isArray(content)
                ? content.some(b => b.type === 'text' && b.text && b.text.trim())
                : typeof content === 'string' && content.trim();
              if (hasText) {
                result.push({ ...next, _agentId: target.agentId, _sessionKey: target.sessionKey, _sessionId: session.sessionId, _direction: 'outbound' });
                break;
              }
            }
            // Stop if we hit another inter-agent user message
            if (
              next.type === 'message' &&
              next.message &&
              next.message.role === 'user' &&
              next.message.provenance &&
              next.message.provenance.kind === 'inter_session'
            ) break;
            j++;
          }
        }
        i++;
      }
    }

    // Sort by timestamp
    result.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    sendJSON(res, result);
    return;
  }

  // GET /api/inter-agent — all inter-agent messages across all sessions
  if (pathname === '/api/inter-agent' && req.method === 'GET') {
    const results = [];
    for (const agentId of Object.keys(AGENT_DIRS)) {
      const sessions = readSessionsIndex(agentId);
      for (const session of sessions) {
        try {
          const messages = await parseJSONL(session.sessionFile);
          for (const entry of messages) {
            if (
              entry.type === 'message' &&
              entry.message &&
              entry.message.provenance &&
              entry.message.provenance.kind === 'inter_session'
            ) {
              results.push({
                ...entry,
                _agentId: agentId,
                _sessionKey: session.sessionKey,
                _sessionId: session.sessionId,
              });
            }
          }
        } catch (_) {}
      }
    }
    results.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    sendJSON(res, results);
    return;
  }

  sendError(res, 'Not found', 404);
};

const server = http.createServer((req, res) => {
  router(req, res).catch((err) => {
    console.error('Unhandled error:', err);
    sendError(res, 'Internal server error');
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`OpenClaw Dashboard server running at http://localhost:${PORT}`);
});
