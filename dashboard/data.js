'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const AGENT_DIRS = {
  cto: '/root/.openclaw/agents/cto/sessions',
  ceo: '/root/.openclaw/agents/ceo/sessions',
};

// ── Sessions index ────────────────────────────────────────────────────────────

/** Read sessions.json for a given agent; returns array of session objects. */
function readSessionsIndex(agentId) {
  const sessionsFile = path.join(AGENT_DIRS[agentId], 'sessions.json');
  try {
    const raw = fs.readFileSync(sessionsFile, 'utf8');
    const index = JSON.parse(raw);
    return Object.entries(index).map(([sessionKey, data]) => ({
      agentId,
      sessionKey,
      sessionId:   data.sessionId,
      updatedAt:   data.updatedAt,
      chatType:    data.chatType,
      lastChannel: data.lastChannel,
      sessionFile: data.sessionFile,
    }));
  } catch (e) {
    console.error(`Failed to read sessions for ${agentId}:`, e.message);
    return [];
  }
}

/** Build a merged sessions index keyed by sessionKey, across all agents. */
function buildSessionsIndex() {
  const index = {};
  for (const agentId of Object.keys(AGENT_DIRS)) {
    for (const s of readSessionsIndex(agentId)) {
      index[s.sessionKey] = s;
    }
  }
  return index;
}

// ── JSONL parsing ─────────────────────────────────────────────────────────────

/** Parse a JSONL file into an array of objects. */
async function parseJSONL(filePath) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(filePath)) return resolve([]);
    const lines = [];
    const rl = readline.createInterface({
      input: fs.createReadStream(filePath),
      crlfDelay: Infinity,
    });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try { lines.push(JSON.parse(trimmed)); } catch (_) { /* skip malformed */ }
    });
    rl.on('close', () => resolve(lines));
    rl.on('error', reject);
  });
}

// ── Session enrichment ────────────────────────────────────────────────────────

/** Attach token totals, inter-agent flag, and message count to a session. */
async function enrichSession(session) {
  const messages = await parseJSONL(session.sessionFile);
  let totalTokens = 0, hasInterAgent = false, messageCount = 0;
  for (const entry of messages) {
    if (entry.type !== 'message') continue;
    messageCount++;
    const usage = entry.message && entry.message.usage;
    if (usage && usage.totalTokens) totalTokens += usage.totalTokens;
    if (entry.message?.provenance?.kind === 'inter_session') hasInterAgent = true;
  }
  return { ...session, totalTokens, hasInterAgent, messageCount };
}

// ── Inter-agent conversation ──────────────────────────────────────────────────

/**
 * Stitch together the Kaspar ↔ Mira conversation by reading both agents'
 * primary Telegram sessions and pairing inbound inter-agent messages with
 * their assistant replies.
 */
async function buildKasparMiraConvo() {
  const sessionsIndex = buildSessionsIndex();

  const targetSessions = [
    { agentId: 'cto', sessionKey: 'agent:cto:telegram:direct:6597377344' },
    { agentId: 'ceo', sessionKey: 'agent:ceo:telegram:direct:6597377344' },
  ];

  const result = [];

  for (const target of targetSessions) {
    const session = sessionsIndex[target.sessionKey];
    if (!session) continue;
    const messages = await parseJSONL(session.sessionFile);

    let i = 0;
    while (i < messages.length) {
      const entry = messages[i];
      const isInboundIA =
        entry.type === 'message' &&
        entry.message?.role === 'user' &&
        entry.message?.provenance?.kind === 'inter_session';

      if (isInboundIA) {
        // Record the inbound message
        result.push({
          ...entry,
          _agentId:    target.agentId,
          _sessionKey: target.sessionKey,
          _sessionId:  session.sessionId,
          _direction:  'inbound',
        });

        // Find the next assistant reply with actual text content
        let j = i + 1;
        while (j < messages.length) {
          const next = messages[j];
          // Stop if we hit another inter-agent user message
          if (next.type === 'message' && next.message?.role === 'user' && next.message?.provenance?.kind === 'inter_session') break;

          if (next.type === 'message' && next.message?.role === 'assistant') {
            const content = next.message.content || [];
            const hasText = Array.isArray(content)
              ? content.some(b => b.type === 'text' && b.text?.trim())
              : typeof content === 'string' && content.trim();
            if (hasText) {
              result.push({
                ...next,
                _agentId:    target.agentId,
                _sessionKey: target.sessionKey,
                _sessionId:  session.sessionId,
                _direction:  'outbound',
              });
              break;
            }
          }
          j++;
        }
      }
      i++;
    }
  }

  result.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  return result;
}

/** Collect all inter-agent messages across every session. */
async function getAllInterAgentMessages() {
  const results = [];
  for (const agentId of Object.keys(AGENT_DIRS)) {
    for (const session of readSessionsIndex(agentId)) {
      try {
        const messages = await parseJSONL(session.sessionFile);
        for (const entry of messages) {
          if (entry.type === 'message' && entry.message?.provenance?.kind === 'inter_session') {
            results.push({ ...entry, _agentId: agentId, _sessionKey: session.sessionKey, _sessionId: session.sessionId });
          }
        }
      } catch (_) {}
    }
  }
  results.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  return results;
}

module.exports = {
  AGENT_DIRS,
  readSessionsIndex,
  parseJSONL,
  enrichSession,
  buildKasparMiraConvo,
  getAllInterAgentMessages,
};
