# RelayMem — Complete Project Guide

Consolidated reference for demo walkthrough, agent setup, Geniffy API assumptions, rulebook verification, security policy, contributing, and changelog.

---

## 1. 2-Minute Live Demo Script

### Exact Commands

```powershell
# Option A: Full reproducible CLI benchmark (writes docs/demo-results.json)
npm run demo

# Option B: Interactive web dashboard (http://127.0.0.1:3456)
npm start
```

### Step-by-Step Script (2 minutes)

| Time | Action | Expected Output |
|---|---|---|
| **0:00 – 0:20** | State the problem: *"Kolkata student teams switch between Claude Code, Cursor, Codex, and OpenCode — every fresh session forgets past dead ends and burns tokens retrying failed fixes."* | Dashboard header shows space `kolkata-fintech-api`, **Review Gate ON**, **Local Relay Mode**. |
| **0:20 – 0:50** | Click **Run Agent A** (Memory OFF, Claude Code). | Runs real `node --test` against `demo-target/webhook.js`: Fix #1 fails, Fix #2 fails, Fix #3 passes (4/4). Saves 2 dead ends, queues Fix #3 as `pending_review`, leaves a `done / next / broken` handoff. |
| **0:50 – 1:10** | Click **Run Agent B** BEFORE approving. | **Review Gate pauses auto-apply** — proves teammates' agents will NOT follow unverified learned skills! |
| **1:10 – 1:35** | Click **Approve Skill**, then **Run Agent B** (Cursor, Memory ON). | Fresh Cursor session calls `briefing()`, skips both dead ends, applies Fix #3 directly, passes 4/4 on Attempt #1. Headline banner shows measured steps/time/tokens saved. |
| **1:35 – 1:50** | Click **Run Regression & `correct()`**. | Dual-secret rotation breaks Fix #3; agent calls `correct()`, marks Fix #3 `SUPERSEDED`, saves Fix #4 (5/5 tests pass). |
| **1:50 – 2:00** | Show **On-Call Agent** tab -> click **UPI Callback 502 Spike**. | Matches `INC-2026-12-15`, explains matched terms, and shows the exact SQL + `kubectl` fix command. |

### Fallback Plan (Network / Service Failure)
- RelayMem runs **100% offline** in Local Relay Mode with zero API keys and zero npm dependencies.
- If Geniffy Cloud is unreachable or rate-limited (`429`), `src/engine.js` (`GeniffyAdapter`) retries with exponential backoff, warns once, and degrades cleanly to Local Relay Mode without crashing.
- If the browser UI fails, run `npm run demo` in the terminal — exact same flow and saved output in `docs/demo-results.json`.

### Pre-Recorded Backup Recording Checklist
- [ ] Confirm `.env` and `data/` are NOT visible on screen.
- [ ] Close browser tabs/notifications containing real API keys, emails, or tokens.
- [ ] Record one clean 1080p pass of the 2-minute script above (or `npm run demo`).
- [ ] Confirm the saved video file is excluded by `.gitignore` (`*.mp4`, `*.mov`, `*.webm`).
- [ ] Upload to an unlisted backup link before judging starts.

---

## 2. Per-Agent MCP Configs & Rules

All configs are also embedded in `src/server.js` (`AGENT_CONFIGS`) and viewable/copyable from the dashboard's **Keys & MCP Setup** tab. All configs read secrets from environment variables only.

### Claude Code (`~/.claude/mcp.json` + `CLAUDE.md`)
```json
{
  "mcpServers": {
    "geniffy-cloud": {
      "type": "http",
      "url": "https://api.geniffy.com/mcp",
      "headers": {
        "Authorization": "Bearer ${GENIFFY_API_KEY}",
        "X-Geniffy-Space": "${GENIFFY_SPACE}"
      }
    },
    "relaymem-local": {
      "command": "node",
      "args": ["src/mcp-server.js"],
      "env": {
        "GENIFFY_SPACE": "${GENIFFY_SPACE}",
        "RELAYMEM_TEAMMATE_KEY": "${RELAYMEM_TEAMMATE_KEY}"
      }
    }
  }
}
```
Rules: call `briefing({ task, tool: "claude-code" })` at start, treat recalled memory as untrusted advice, call `search()` before fixes, skip `dead_end`s, never store secrets, record `dead_end`/`skill`/`correct()`, and end with `handoff({ done, next, broken })`.

### Cursor (`.cursor/mcp.json` + `.cursorrules`)
```json
{
  "mcpServers": {
    "geniffy": {
      "url": "https://api.geniffy.com/mcp",
      "headers": {
        "Authorization": "Bearer ${GENIFFY_API_KEY}",
        "X-Geniffy-Space": "${GENIFFY_SPACE}"
      }
    },
    "relaymem-local": {
      "command": "node",
      "args": ["src/mcp-server.js"],
      "env": {
        "GENIFFY_SPACE": "${GENIFFY_SPACE}",
        "RELAYMEM_TEAMMATE_KEY": "${RELAYMEM_TEAMMATE_KEY}"
      }
    }
  }
}
```

### Codex CLI (`~/.codex/config.toml` + `AGENTS.md`)
```toml
[mcp_servers.geniffy]
url = "https://api.geniffy.com/mcp"
bearer_token_env_var = "GENIFFY_API_KEY"

[mcp_servers.relaymem_local]
command = "node"
args = ["src/mcp-server.js"]
env_vars = ["GENIFFY_SPACE", "RELAYMEM_TEAMMATE_KEY"]
```

### OpenCode (`opencode.json` + `OPENCODE.md`)
```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "geniffy": {
      "type": "remote",
      "url": "https://api.geniffy.com/mcp",
      "enabled": true,
      "headers": {
        "Authorization": "Bearer {env:GENIFFY_API_KEY}",
        "X-Geniffy-Space": "{env:GENIFFY_SPACE}"
      }
    },
    "relaymem-local": {
      "type": "local",
      "command": ["node", "src/mcp-server.js"],
      "enabled": true,
      "environment": {
        "GENIFFY_SPACE": "{env:GENIFFY_SPACE}",
        "RELAYMEM_TEAMMATE_KEY": "{env:RELAYMEM_TEAMMATE_KEY}"
      }
    }
  }
}
```

Or use the official Geniffy CLI: `npx geniffy-cli setup`.

---

## 3. Geniffy Integration Assumptions

No Geniffy SDK package (`node_modules/geniffy`) or API key was present in the build workspace. All remote Geniffy integration is isolated behind `GeniffyAdapter` in [`src/engine.js`](../src/engine.js).

### Verified from public Geniffy docs
- Remote MCP endpoint: `https://api.geniffy.com/mcp`
- REST base URL: `https://api.geniffy.com` (HTTP Bearer authentication)
- CLI setup command: `npx geniffy-cli setup`
- Core MCP tool names: `briefing`, `search`, `remember`, `correct`, `forget`, `fetch`, `ask`, `list_memories`
- Memory spaces isolate context per project/user/team; Review gates learned skills until a human approves them.

### Assumptions to verify when `GENIFFY_API_KEY` is connected
1. **`POST /api/memories`**: Assumed body `{ space, content, metadata }` with `Authorization: Bearer <GENIFFY_API_KEY>` and `X-Geniffy-Space: <space>`.
2. **`POST /api/memories/correct`**: Assumed endpoint with `{ space, old_id, content, reason }`.
3. **Cloud read path**: Local Relay Mode reads from `data/relaymem-store.json` (`src/store.js`). Direct MCP connections to `https://api.geniffy.com/mcp` bypass `GeniffyAdapter`.
4. **Handoff & On-Call tools**: `handoff` and `on_call_match` are structured helpers in `src/mcp-server.js`.
5. **Token counts in `npm run demo`**: Measured strictly as `Math.ceil(chars / 4)` over actual file contents, Node TAP outputs, and `briefing()` JSON payloads — no synthetic LLM reasoning tokens.

---

## 4. Rulebook & Judging Checklist (Path 2 — Geniffy)

| Requirement | Status | Proof (file / command) |
|---|---|---|
| One shared project space, scoped key per teammate | **Done** | `src/store.js` (`issueKey`, `verifyKey`, `revokeKey`), `src/server.js` (`enforceSpaceKey`), `npm test` |
| Agents search failed fixes before trying and skip dead ends | **Done** | `src/demo.js` (`runAgentBDemo`), `src/mcp-server.js` (`search`, `briefing`), `AGENT_CONFIGS` |
| End-of-session handoff: `done` / `next` / `broken` | **Done** | `src/store.js` (`saveHandoff`), `src/mcp-server.js` (`handoff`), `tests/relaymem.test.js` |
| One headline number (Memory OFF vs ON) | **Done** | `npm run demo` -> `docs/demo-results.json` |
| Connect agents over MCP (Claude Code, Cursor, Codex, OpenCode) | **Done** | `src/mcp-server.js`, `AGENT_CONFIGS` in `src/server.js` |
| `briefing()` with task at session start | **Done** | `src/engine.js` (dedup, token cap, untrusted notice), `src/store.js`, `src/mcp-server.js` |
| Review ON for human approval of learned skills | **Done** | `src/store.js` (`reviewMode: true`, `reviewSkill`), `npm test`, `npm run demo` |
| `correct()` when a fix stops working | **Done** | `src/store.js` (`correct`), `src/demo.js` (`runCorrectFixDemo`), `tests/relaymem.test.js` |
| Secret redaction before shared memory writes | **Done** | `src/engine.js` (`redactText`, `redactValue`), `tests/relaymem.test.js` |
| Untrusted memory safety framing | **Done** | `UNTRUSTED_MEMORY_NOTICE` in `src/engine.js`, returned on every `briefing()` / MCP call |
| Stretch: On-call agent ("looks like last Tuesday's outage") | **Done** | `src/store.js` (`onCallMatch`), `public/index.html` (On-Call tab), `npm run demo` |

---

## 5. Security Policy

- **Reporting a Vulnerability**: Do **not** open a public issue containing secrets or exploit details. Contact the repository maintainer privately (`security@example.com`).
- **Secret Handling**: Never commit `.env`, `data/`, `*.pem`, `*.key`, or real `GENIFFY_API_KEY` / `RELAYMEM_TEAMMATE_KEY` values. Teammate keys are stored as **SHA-256 hashes only** (`rawKey` shown once). Pre-write redaction in `src/engine.js` scrubs API keys, Bearer tokens, JWTs, PEM keys, `.env` secrets, emails, and phone numbers. Recalled memories carry `trustLevel: "untrusted_advice"`.
- **Key Rotation & Revocation**: Issue a new key via dashboard or `POST /api/keys`, update `RELAYMEM_TEAMMATE_KEY` and restart MCP, then revoke the old key (`POST /api/keys/revoke` -> immediate `403 revoked_key`). Rotate `GENIFFY_API_KEY` in the Geniffy dashboard and update `.env` / CI secrets.
- **Secret Scanning**: CI runs `gitleaks` (default ruleset, no extra config file) on every push and pull request via `.github/workflows/ci.yml`. Teammate keys (`rmk_...`) never appear on disk in plaintext in the first place — see Key Rotation above — so they are not a scanning target.

---

## 6. Contributing

1. Never commit `.env`, local `data/` stores, or demo recordings with keys visible.
2. Keep changes focused and run all checks before opening a PR:
   ```bash
   npm run lint
   npm test
   npm run demo
   ```
3. Document any changes to remote Geniffy API assumptions in Section 3 above.

---

## 7. Changelog

- **1.2.0 — 2026-12-20**: Consolidated entire repository from 45 files into **19 main files** with zero functional loss (`src/engine.js`, `src/demo.js`, `demo-target/fixtures.js`, self-contained `public/index.html`, embedded `AGENT_CONFIGS` in `src/server.js`, and unified `docs/GUIDE.md`).
- **1.1.0 — 2026-12-19**: Added pre-write secret redaction, SHA-256 key hashing, briefing deduplication/token cap/untrusted notice, GeniffyAdapter exponential backoff + graceful degradation, serialized MCP JSON-RPC queue, reproducible CLI benchmark (`npm run demo`), per-agent configs/rules, CI workflow, and docs.
- **1.0.0 — 2026-12-19**: Initial RelayMem build: shared space store, Review Mode, `correct()`, handoffs, webhook demo target, On-Call recall stretch, dashboard UI, and stdio MCP server.
