'use strict';

const fs   = require('fs');
const path = require('path');
const {
  AGENT_DIRS,
  readSessionsIndex,
  parseJSONL,
  enrichSession,
  buildKasparMiraConvo,
  getAllInterAgentMessages,
} = require('./data');

const PORT = 7891;

// ── HTTP helpers ──────────────────────────────────────────────────────────────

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

// ── Static file map ───────────────────────────────────────────────────────────

const STATIC = {
  '/':           { file: path.join(__dirname, 'index.html'), mime: 'text/html; charset=utf-8' },
  '/index.html': { file: path.join(__dirname, 'index.html'), mime: 'text/html; charset=utf-8' },
  '/style.css':  { file: path.join(__dirname, 'style.css'),  mime: 'text/css; charset=utf-8' },
  '/app.js':     { file: path.join(__dirname, 'app.js'),     mime: 'application/javascript; charset=utf-8' },
};

// ── Route handlers ────────────────────────────────────────────────────────────

function serveStatic(res, entry) {
  try {
    const content = fs.readFileSync(entry.file, 'utf8');
    res.writeHead(200, { 'Content-Type': entry.mime });
    res.end(content);
  } catch (e) {
    sendError(res, 'File not found', 404);
  }
}

async function handleGetSessions(res) {
  const allSessions = [];
  for (const agentId of Object.keys(AGENT_DIRS)) {
    for (const s of readSessionsIndex(agentId)) {
      try {
        allSessions.push(await enrichSession(s));
      } catch (_) {
        allSessions.push(s);
      }
    }
  }
  allSessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  sendJSON(res, allSessions);
}

async function handleGetSession(res, agentId, sessionId) {
  if (!AGENT_DIRS[agentId]) return sendError(res, 'Unknown agentId', 400);

  const filePath = path.join(AGENT_DIRS[agentId], `${sessionId}.jsonl`);
  const resolved = path.resolve(filePath);
  const allowed  = path.resolve(AGENT_DIRS[agentId]);
  if (!resolved.startsWith(allowed)) return sendError(res, 'Forbidden', 403);

  try {
    sendJSON(res, await parseJSONL(resolved));
  } catch (e) {
    sendError(res, `Failed to read session: ${e.message}`);
  }
}

async function handleGetKasparMiraConvo(res) {
  try {
    sendJSON(res, await buildKasparMiraConvo());
  } catch (e) {
    sendError(res, `Failed to build convo: ${e.message}`);
  }
}

async function handleGetInterAgent(res) {
  try {
    sendJSON(res, await getAllInterAgentMessages());
  } catch (e) {
    sendError(res, `Failed to fetch inter-agent messages: ${e.message}`);
  }
}

// ── Main router ───────────────────────────────────────────────────────────────

async function router(req, res) {
  const { pathname } = new URL(req.url, `http://localhost:${PORT}`);

  if (req.method === 'OPTIONS') {
    setCORSHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  // Static files
  if (STATIC[pathname]) return serveStatic(res, STATIC[pathname]);

  // API routes (GET only)
  if (req.method !== 'GET') return sendError(res, 'Method not allowed', 405);

  if (pathname === '/api/sessions')              return handleGetSessions(res);
  if (pathname === '/api/convo/kaspar-mira')     return handleGetKasparMiraConvo(res);
  if (pathname === '/api/inter-agent')           return handleGetInterAgent(res);

  const sessionMatch = pathname.match(/^\/api\/session\/([^/]+)\/([^/]+)$/);
  if (sessionMatch) return handleGetSession(res, sessionMatch[1], sessionMatch[2]);

  sendError(res, 'Not found', 404);
}

module.exports = { router };
