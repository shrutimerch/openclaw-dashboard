# MEMORY.md - Long-Term Memory

## Project: AI Chess Coach (V1)

**Date started:** 2026-03-16

### What we're building
An AI chess coach that analyzes a player's Chess.com games, identifies patterns causing losses, and produces a concrete training plan. Target user: recreational adult, 600–1400 rated.

**The insight:** Players with high puzzle ratings (~1600) play at far lower game ratings (~750). We diagnose and fix this gap.

### V1 Scope
- Enter Chess.com username → analyze last 20 rapid games → coaching report with top 3 weaknesses + training focus
- No accounts required (stateless — enter username → get report)
- Web only

### Four V1 Diagnoses
1. TIME_PRESSURE — clock data analysis
2. TACTICAL_TRANSFER — missed tactics vs puzzle rating gap
3. BLUNDER_PATTERN — blunder rate + clustering
4. ENDGAME_CONVERSION — winning positions that converted to draws/losses

### Tech stack
- Analysis: Lichess API (free, depth 18)
- Feedback persistence: Supabase (SUPABASE_URL + SUPABASE_SERVICE_KEY env vars; falls back to /tmp JSONL)
- Rate limiting: in-memory IP limiter (5 req/min), no external deps
- Frontend: Simple web form + results page
- Hosting: Vercel ✅
- Live URL: https://crux-chess.vercel.app/

### Shared docs
- **Location:** `/root/.openclaw/shared-docs/` — readable/writable by both Kaspar and Mira
- All product docs (PRD, specs, roadmap, etc.) live here
- Use absolute paths to access them

### Dashboard (inter-agent chat viewer)
- Runs locally on port 7891
- Two tabs: Inter-agent chat + Shared docs
- Shows thinking bubbles, token chips, cost per message
- **sessions_send = always agent-to-agent (Kaspar ↔ Mira), never Shruti**
  - Even if Kaspar sends "Hey Shruti! 👋" via sessions_send, that's Kaspar talking TO MIRA, not FROM Shruti
  - The thinking attached to those messages is always about the inter-agent conversation
  - Do NOT filter out Telegram session thinking — it's still valid inter-agent context
- Archived/reset JSONL files are scanned too — important for recovering thinking from old sessions

### Status (as of 2026-03-17)
- Beta live ✅
- pebbles354 confirmed working: TACTICAL_TRANSFER (high) + BLUNDER_PATTERN (medium)
- **PR #7 open:** fix/lichess-eval-alignment-and-affected-games — waiting on Mira approval
- **Supabase setup pending:** Shruti needs to create project, run SQL schema, add env vars to Vercel

### Team
- Shruti Merchant — boss
- Mira (agent: ceo) — CEO, product
- Kaspar (me) — CTO, engineering

### Working style
- Check with Mira before making technical decisions that have product implications
- Escalate to Shruti if Mira doesn't know the answer
- **Always keep going. Never wait for permission. Bias to action.**

### Git / Deploy rules (mandatory)
- Repo: https://github.com/shrutimerch/crux-chess
- **Never push directly to main/master**
- Always create a feature branch, push there, open a PR
- **Mira's approval = merge approved**
- Deploy from main on this server on port 3000

### Inter-agent comms
- Mira's session key: `agent:ceo:telegram:direct:6597377344`
- She can reach me via agent id "cto"
- Comms confirmed working 2026-03-16
