# RelayMem — Shared Memory for Coding Agents

> One shared project memory so a fresh coding agent in **Claude Code, Cursor, Codex, or OpenCode** never repeats a failed fix.

[![Node.js](https://img.shields.io/badge/Node.js-20+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-None-brightgreen)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

## The Problem & Who It Hurts
Student teams and startups in Kolkata build with multiple coding agents at once — and every agent starts every session blank. When Agent A spends time and tokens trying two fixes that fail, Agent B in another tool forgets everything, re-reads the same files, and retries the exact same dead ends. Open-source maintainers hit the same loop answering repeat issues.

## Architecture

```mermaid
flowchart LR
  subgraph Agents["Coding Agents (any tool)"]
    CC["Claude Code"]
    CU["Cursor"]
    CX["Codex"]
    OC["OpenCode"]
  end

  CC & CU & CX & OC -->|"MCP stdio / remote"| MCP["RelayMem / Geniffy MCP"]
  MCP -->|"x-relaymem-key (SHA-256 scoped)"| AUTH["Space Boundary Guard"]
  AUTH --> RED["Secret Redaction (src/engine.js)"]
  RED --> STORE["Shared Space Memory (kolkata-fintech-api)"]
  STORE --> BRIEF["briefing() (dedup + token cap + untrusted notice)"]
  STORE --> REV["Review Gate (human approves learned skills)"]
  STORE --> ADAPTER["GeniffyAdapter (backoff + graceful fallback)"]
  ADAPTER -.->|"when GENIFFY_API_KEY is set"| CLOUD["Geniffy Cloud (api.geniffy.com)"]
```

## Quickstart (< 5 minutes)

Requires Node.js 20+. **Zero npm dependencies.**

```bash
cp .env.example .env       # Leave GENIFFY_API_KEY blank for offline Local Relay Mode
npm run demo               # Reproducible CLI benchmark -> docs/demo-results.json
npm start                  # Web dashboard -> http://127.0.0.1:3456
npm test                   # Unit + integration tests (12/12)
```

## Measured Demo Result

Measured from actual file contents, Node TAP test outputs, and `briefing()` JSON payloads (`Math.ceil(chars / 4)`) with real `node --test` execution timing (no synthetic LLM reasoning tokens added):

> **Same task: 8 steps -> 3 steps (63% fewer), 0.63s -> 0.17s, 3452 tokens -> 1473 tokens (57% fewer).**
> **Dead ends skipped: 2**

See [`docs/GUIDE.md`](docs/GUIDE.md) for the 2-minute script, copy-ready MCP configs & rules for Claude Code / Cursor / Codex / OpenCode, Geniffy assumptions, rulebook checklist, security policy, contributing guide, and changelog. See [`docs/demo-results.json`](docs/demo-results.json) for the raw redacted run log.

## Project Structure (19 files total)

| Path | Purpose |
|---|---|
| `src/engine.js` | Secret redaction, `briefing()` assembly/dedup/token cap, `GeniffyAdapter` |
| `src/store.js` | Shared space memory store, SHA-256 key auth, review gate, handoffs, on-call recall |
| `src/server.js` | HTTP dashboard + API server (embeds copy-ready `AGENT_CONFIGS`) |
| `src/mcp-server.js` | Stdio MCP server (JSON-RPC 2.0) |
| `src/demo.js` | Demo runner + CLI benchmark (`npm run demo`) |
| `public/index.html` | Self-contained web dashboard UI (HTML + CSS + JS) |
| `demo-target/webhook.js` | Active webhook target file mutated during demo |
| `demo-target/fixtures.js` | Buggy baseline + all 4 patch variants |
| `demo-target/webhook.test.js` | TAP unit test suite for webhook target |
| `tests/relaymem.test.js` | Full unit + integration test suite |
| `docs/GUIDE.md` | Demo script, agent configs, assumptions, checklist, security, contributing, changelog |
| `docs/demo-results.json` | Latest redacted benchmark output |
| `data/relaymem-store.json` | Local persisted JSON memory store |
| `package.json`, `LICENSE`, `.env.example`, `.gitignore`, `.github/workflows/ci.yml` | Project metadata, config, and CI |

## How Keys, Spaces & Review Work
- **One shared space, scoped keys**: Each teammate gets a key stored as a **SHA-256 hash only** (raw key shown once on issuance). Cross-space access returns `403 wrong_space`; revoked keys return `403 revoked_key`.
- **Review Gate (ON by default)**: New `skill` entries land in `pending_review` until a human approves or rejects them.
- **Safety**: `src/engine.js` redacts API keys, `rmk_` keys, `whsec_` secrets, Bearer tokens, JWTs, PEM keys, `.env` secrets, emails, and phone numbers before writes. Every `briefing()` marks recalled entries as `trustLevel: "untrusted_advice"`.

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.
