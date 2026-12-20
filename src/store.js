import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactValue, redactText, assembleBriefing } from './engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_DATA_FILE = path.join(__dirname, '..', 'data', 'relaymem-store.json');
const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT
);
export const DEFAULT_SPACE = process.env.GENIFFY_SPACE || 'kolkata-fintech-api';
export const DEFAULT_DATA_FILE =
  process.env.RELAYMEM_DATA_FILE ||
  (IS_SERVERLESS ? path.join(os.tmpdir(), 'relaymem-store.json') : REPO_DATA_FILE);

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey)).digest('hex');
}

function nowIso() {
  return new Date().toISOString();
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_.\-:]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'our', 'your', 'you', 'can', 'will',
  'into', 'about', 'after', 'before', 'when', 'where', 'how', 'why', 'what',
  'still', 'only', 'just', 'then', 'than', 'also', 'been', 'being', 'does',
]);

function significantTokens(text) {
  return tokenize(text).filter((t) => !STOP_WORDS.has(t));
}

function computeSimilarity(queryText, docText) {
  const qTokens = [...new Set(significantTokens(queryText))];
  if (qTokens.length === 0) return { score: 0, matchedTerms: [] };
  const dTokens = new Set(significantTokens(docText));
  const docLower = String(docText || '').toLowerCase();

  let score = 0;
  let exactHits = 0;
  const matchedTerms = [];
  for (const qt of qTokens) {
    if (dTokens.has(qt)) {
      score += 2.0;
      exactHits += 1;
      matchedTerms.push(qt);
    } else if (qt.length >= 4 && docLower.includes(qt)) {
      score += 1.0;
      exactHits += 1;
      matchedTerms.push(qt);
    } else {
      for (const dt of dTokens) {
        if (qt.length >= 4 && dt.length >= 4 && (dt.startsWith(qt.slice(0, 4)) || qt.startsWith(dt.slice(0, 4)))) {
          score += 0.6;
          matchedTerms.push(`${qt}~${dt}`);
          break;
        }
      }
    }
  }
  const normalized = Math.min(1, score / (qTokens.length * 2.0));
  return {
    score: exactHits === 0 ? normalized * 0.4 : normalized,
    matchedTerms: [...new Set(matchedTerms)],
  };
}

function generateId(prefix) {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

export function createSeedState(space = DEFAULT_SPACE) {
  // No plaintext keys are ever stored in the repo or JSON store.
  // Keys are provisioned via issueKey() (shown once) or env vars.
  const seedKeys = [];
  const envKey = process.env.RELAYMEM_TEAMMATE_KEY;
  if (envKey && !envKey.startsWith('YOUR_')) {
    seedKeys.push({
      id: 'key_env_default',
      teammate: 'Environment Agent',
      role: 'Scoped MCP Key',
      defaultTool: 'claude-code',
      space,
      preview: `${envKey.slice(0, 8)}...${envKey.slice(-4)}`,
      keyHash: hashKey(envKey),
      createdAt: nowIso(),
      revoked: false,
    });
  }

  // Historical incidents for the Stretch On-Call Agent
  const seedMemories = [
    {
      id: 'inc_20261215_upi',
      space,
      kind: 'incident',
      status: 'approved',
      title: 'UPI Callback 502 Spike — PgBouncer Pool Exhausted',
      content:
        'Last Tuesday (Dec 15) at 19:40 IST, P99 latency jumped to 18s and /api/upi/callback returned 502 Bad Gateway. Root cause: webhook retry storm filled PgBouncer transaction pool (max_client_conn=120) because idempotency lock queries lacked an index on txn_ref.',
      tags: ['outage', '502', 'upi-callback', 'pgbouncer', 'pool-exhausted', 'latency', 'tuesday'],
      errorCode: 'ERR_PGBOUNCER_TIMEOUT',
      fixCommand: 'psql "$DB_URL" -c "CREATE INDEX CONCURRENTLY idx_upi_txn_ref ON upi_events(txn_ref);" && kubectl rollout restart deploy/upi-callback',
      dayLabel: 'Last Tuesday (Dec 15, 2026 · 19:40 IST)',
      incidentCode: 'INC-2026-12-15',
      tool: 'opencode',
      teammate: 'Rohan Das',
      createdAt: '2026-12-15T14:10:00.000Z',
      updatedAt: '2026-12-15T15:02:00.000Z',
      approvedBy: 'Arjun Sen',
      approvedAt: '2026-12-15T15:10:00.000Z',
      redactionCount: 0,
    },
    {
      id: 'inc_20261208_redis',
      space,
      kind: 'incident',
      status: 'approved',
      title: 'Session Cluster ECONNRESET After Idle NAT Drop',
      content:
        'Dec 8 outage: Node API pods logged Redis ECONNRESET every 300s causing random user logouts during checkout. Root cause: cloud NAT silently dropped idle TCP sockets because ioredis keepAlive was disabled.',
      tags: ['outage', 'redis', 'econnreset', 'session-cluster', 'nat', 'logout', 'tcp'],
      errorCode: 'ECONNRESET',
      fixCommand: 'Set keepAlive: 10000 and enableReadyCheck: true in src/redis.js, then redeploy api-gateway',
      dayLabel: 'Two Weeks Ago (Dec 8, 2026 · 11:20 IST)',
      incidentCode: 'INC-2026-12-08',
      tool: 'claude-code',
      teammate: 'Priya Mukherjee',
      createdAt: '2026-12-08T05:50:00.000Z',
      updatedAt: '2026-12-08T06:25:00.000Z',
      approvedBy: 'Rohan Das',
      approvedAt: '2026-12-08T06:40:00.000Z',
      redactionCount: 0,
    },
    {
      id: 'dec_raw_body_rule',
      space,
      kind: 'decision',
      status: 'approved',
      title: 'All payment routes must capture raw Buffer before JSON parser',
      content:
        'Team decision (ADR-014): Never run express.json() globally ahead of /webhooks/*. Mount raw body capture middleware for HMAC verification so whitespace and key ordering remain untouched.',
      tags: ['decision', 'adr', 'webhook', 'hmac', 'raw-body', 'express'],
      tool: 'claude-code',
      teammate: 'Arjun Sen',
      createdAt: '2026-12-13T08:00:00.000Z',
      updatedAt: '2026-12-13T08:00:00.000Z',
      approvedBy: 'Arjun Sen',
      approvedAt: '2026-12-13T08:05:00.000Z',
      redactionCount: 0,
    },
  ];

  return {
    version: 2,
    space,
    reviewMode: true,
    keys: seedKeys,
    memories: seedMemories,
    handoffs: [],
    redactionTotal: 0,
    auditLog: [
      {
        id: generateId('aud'),
        at: '2026-12-15T15:10:00.000Z',
        actor: 'Arjun Sen',
        tool: 'dashboard',
        action: 'review_approved',
        detail: 'Approved incident runbook INC-2026-12-15 (PgBouncer pool exhaustion)',
      },
    ],
    metrics: {
      baselineRun: null,
      memoryOnRun: null,
      correctedRun: null,
      history: [],
    },
  };
}

export class MemoryStore {
  constructor(filePath = DEFAULT_DATA_FILE, space = DEFAULT_SPACE) {
    this.filePath = filePath;
    this.space = space;
    this.state = null;
    this.load();
  }

  load() {
    const candidateFiles =
      this.filePath === DEFAULT_DATA_FILE && IS_SERVERLESS && this.filePath !== REPO_DATA_FILE
        ? [this.filePath, REPO_DATA_FILE]
        : [this.filePath];
    for (const candidate of candidateFiles) {
      try {
        if (fs.existsSync(candidate)) {
          const raw = fs.readFileSync(candidate, 'utf8');
          const parsed = JSON.parse(raw);
          // Strip any legacy plaintext key fields from v1 stores automatically
          if (Array.isArray(parsed.keys)) {
            parsed.keys = parsed.keys.map(({ rawForDemo, ...safe }) => safe);
          }
          parsed.redactionTotal = parsed.redactionTotal || 0;
          this.state = parsed;
          this.space = this.state.space || DEFAULT_SPACE;
          return;
        }
      } catch {
        // Fall back to next candidate or clean seed state
      }
    }
    this.state = createSeedState(this.space);
    this.save();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (err) {
      if (err && (err.code === 'EROFS' || err.code === 'EACCES' || err.code === 'ENOENT')) {
        const fallback = path.join(os.tmpdir(), 'relaymem-store.json');
        if (this.filePath !== fallback) {
          this.filePath = fallback;
          try {
            fs.mkdirSync(path.dirname(fallback), { recursive: true });
            fs.writeFileSync(fallback, JSON.stringify(this.state, null, 2), 'utf8');
          } catch {
            // Stay in-memory if filesystem is completely unwritable
          }
        }
        return;
      }
      throw err;
    }
  }

  resetDemoData({ keepKeys = true } = {}) {
    const previousKeys = keepKeys ? this.state.keys : null;
    this.state = createSeedState(this.space);
    if (previousKeys && previousKeys.length > 0) {
      this.state.keys = previousKeys.map(({ rawForDemo, ...safe }) => safe);
    }
    this.logAudit('system', 'dashboard', 'demo_reset', 'Reset workspace memories and demo counters to clean baseline');
    this.save();
    return this.getSnapshot();
  }

  logAudit(actor, tool, action, detail) {
    const safeDetail = redactText(String(detail || '')).text;
    this.state.auditLog.unshift({
      id: generateId('aud'),
      at: nowIso(),
      actor: redactText(String(actor || 'system')).text,
      tool: tool || 'mcp',
      action,
      detail: safeDetail,
    });
    if (this.state.auditLog.length > 80) {
      this.state.auditLog.length = 80;
    }
  }

  // ---- Space & Teammate API Key Enforcement ----

  verifyKey(rawKey, requestedSpace) {
    if (!rawKey) {
      return { ok: false, status: 401, code: 'missing_key', error: 'Missing teammate space key' };
    }
    const digest = hashKey(rawKey);
    const keyRecord = this.state.keys.find((k) => k.keyHash === digest);
    if (!keyRecord) {
      return { ok: false, status: 401, code: 'invalid_key', error: 'Invalid teammate space key' };
    }
    if (keyRecord.revoked) {
      return {
        ok: false,
        status: 403,
        code: 'revoked_key',
        error: `Key for ${keyRecord.teammate} has been revoked`,
      };
    }
    if (requestedSpace && requestedSpace !== keyRecord.space) {
      this.logAudit(
        keyRecord.teammate,
        keyRecord.defaultTool,
        'cross_space_blocked',
        `Blocked access to "${requestedSpace}" (key scoped strictly to "${keyRecord.space}")`
      );
      this.save();
      return {
        ok: false,
        status: 403,
        code: 'wrong_space',
        error: `Space boundary violation: key for ${keyRecord.teammate} is scoped strictly to "${keyRecord.space}", cannot access "${requestedSpace}".`,
      };
    }
    return { ok: true, keyRecord: this.sanitizeKey(keyRecord) };
  }

  /**
   * Tests a key ID's space scope server-side without ever exposing key material.
   */
  verifyKeyScopeById(keyId, requestedSpace) {
    const rec = this.state.keys.find((k) => k.id === keyId);
    if (!rec) return { ok: false, status: 404, code: 'key_not_found', error: 'Key record not found' };
    if (rec.revoked) {
      return { ok: false, status: 403, code: 'revoked_key', error: `Key for ${rec.teammate} has been revoked` };
    }
    if (requestedSpace && requestedSpace !== rec.space) {
      this.logAudit(
        rec.teammate,
        rec.defaultTool,
        'cross_space_blocked',
        `Blocked access to "${requestedSpace}" (key scoped strictly to "${rec.space}")`
      );
      this.save();
      return {
        ok: false,
        status: 403,
        code: 'wrong_space',
        error: `Space boundary violation: key for ${rec.teammate} is scoped strictly to "${rec.space}", cannot access "${requestedSpace}".`,
      };
    }
    return { ok: true, keyRecord: this.sanitizeKey(rec) };
  }

  issueKey({ teammate, role = 'Developer', defaultTool = 'opencode' }) {
    const cleanName = redactText(String(teammate || '').trim()).text;
    if (!cleanName) throw new Error('Teammate name is required');
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 12) || 'dev';
    const rand = crypto.randomBytes(12).toString('hex');
    const rawKey = `rmk_${slug}_${rand}`;
    const record = {
      id: generateId('key'),
      teammate: cleanName,
      role: String(role || 'Developer').trim(),
      defaultTool: String(defaultTool || 'opencode').trim(),
      space: this.space,
      preview: `rmk_${slug}_...${rand.slice(-4)}`,
      keyHash: hashKey(rawKey),
      createdAt: nowIso(),
      revoked: false,
    };
    this.state.keys.push(record);
    this.logAudit('admin', 'dashboard', 'key_issued', `Issued space-scoped key ${record.preview} for ${cleanName} (${this.space})`);
    this.save();
    // Raw key is returned ONCE to the caller and never persisted in plaintext
    return { ...this.sanitizeKey(record), rawKey };
  }

  revokeKey(keyId) {
    const rec = this.state.keys.find((k) => k.id === keyId);
    if (!rec) throw new Error(`Key ${keyId} not found`);
    rec.revoked = true;
    rec.revokedAt = nowIso();
    this.logAudit('admin', 'dashboard', 'key_revoked', `Revoked key ${rec.preview} for ${rec.teammate}`);
    this.save();
    return this.sanitizeKey(rec);
  }

  sanitizeKey(k) {
    return {
      id: k.id,
      teammate: k.teammate,
      role: k.role,
      defaultTool: k.defaultTool,
      space: k.space,
      preview: k.preview,
      createdAt: k.createdAt,
      revoked: Boolean(k.revoked),
      revokedAt: k.revokedAt || null,
    };
  }

  // ---- Review Mode ----

  setReviewMode(enabled, actor = 'admin') {
    this.state.reviewMode = Boolean(enabled);
    this.logAudit(
      actor,
      'dashboard',
      'review_mode_toggled',
      `Review Mode turned ${this.state.reviewMode ? 'ON (learned skills require human approval)' : 'OFF (auto-approve learned skills)'}`
    );
    this.save();
    return this.state.reviewMode;
  }

  reviewSkill(id, decision, reviewer = 'Priya Mukherjee', note = '') {
    const mem = this.state.memories.find((m) => m.id === id);
    if (!mem) throw new Error(`Memory ${id} not found`);
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new Error('Decision must be "approved" or "rejected"');
    }
    const safeNote = redactText(note || (decision === 'approved' ? 'Verified fix against test suite.' : 'Needs revision before sharing.')).text;
    mem.status = decision;
    mem.approvedBy = redactText(reviewer).text;
    mem.approvedAt = nowIso();
    mem.reviewNote = safeNote;
    mem.updatedAt = nowIso();
    this.logAudit(
      reviewer,
      'dashboard',
      `review_${decision}`,
      `${decision === 'approved' ? 'Approved' : 'Rejected'} learned skill "${mem.title}"`
    );
    this.save();
    return mem;
  }

  // ---- Core Geniffy Memory Tools ----

  remember({
    kind = 'note',
    task = '',
    title,
    content,
    attemptedFix = '',
    outcome = '',
    tags = [],
    errorCode = '',
    patchRef = '',
    fixCommand = '',
    tool = 'claude-code',
    teammate = 'Arjun Sen',
    source = 'mcp',
    filesTouched = [],
    dayLabel = '',
    incidentCode = '',
  }) {
    if (!title && !content) throw new Error('title or content is required');
    const normalizedKind = ['dead_end', 'skill', 'decision', 'incident', 'note'].includes(kind)
      ? kind
      : 'note';

    // Redact ALL sensitive values before writing to shared memory
    const scrubbed = redactValue({
      task,
      title: title || String(content).slice(0, 72),
      content: String(content || ''),
      attemptedFix,
      errorCode,
      fixCommand,
      teammate,
      tags: Array.isArray(tags) ? tags.map((t) => String(t).toLowerCase()) : [],
      filesTouched: Array.isArray(filesTouched) ? filesTouched : [],
    });
    const safe = scrubbed.value;

    // Deduplicate near-identical active entry of same kind to prevent noise bloat
    const existing = this.state.memories.find((m) => {
      if (m.kind !== normalizedKind || m.status === 'superseded' || m.status === 'rejected') return false;
      const sim = computeSimilarity(`${safe.title} ${safe.content}`, `${m.title} ${m.content}`);
      return sim.score >= 0.88 && (m.errorCode || '') === (safe.errorCode || '');
    });
    if (existing) {
      existing.updatedAt = nowIso();
      this.logAudit(safe.teammate, tool, 'memory_deduplicated', `Skipped duplicate [${normalizedKind}] "${safe.title}" (matches ${existing.id})`);
      this.save();
      return { ...existing, deduplicated: true, redactionCount: scrubbed.redactionCount };
    }

    let status = 'active';
    if (normalizedKind === 'skill') {
      status = this.state.reviewMode ? 'pending_review' : 'approved';
    } else if (normalizedKind === 'dead_end' || normalizedKind === 'decision' || normalizedKind === 'incident') {
      status = 'approved';
    }

    const derivedOutcome =
      outcome || (normalizedKind === 'dead_end' ? 'fail' : normalizedKind === 'skill' ? 'pass' : 'info');

    const entry = {
      id: generateId(normalizedKind === 'dead_end' ? 'dead' : normalizedKind === 'skill' ? 'skl' : 'mem'),
      space: this.space,
      kind: normalizedKind,
      status,
      task: safe.task || '',
      title: safe.title,
      content: safe.content,
      attemptedFix: safe.attemptedFix || '',
      outcome: derivedOutcome,
      tags: safe.tags,
      errorCode: safe.errorCode || '',
      patchRef: patchRef || '',
      fixCommand: safe.fixCommand || '',
      filesTouched: safe.filesTouched,
      dayLabel: dayLabel || '',
      incidentCode: incidentCode || '',
      tool,
      teammate: safe.teammate,
      source,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      supersededBy: null,
      corrects: null,
      redactionCount: scrubbed.redactionCount,
      redactionTypes: scrubbed.redactionTypes,
    };

    if (scrubbed.redactionCount > 0) {
      this.state.redactionTotal = (this.state.redactionTotal || 0) + scrubbed.redactionCount;
    }

    this.state.memories.unshift(entry);
    const redactTag = scrubbed.redactionCount > 0 ? ` [${scrubbed.redactionCount} secret(s) redacted]` : '';
    this.logAudit(
      safe.teammate,
      tool,
      normalizedKind === 'dead_end' ? 'dead_end_recorded' : normalizedKind === 'skill' ? 'skill_proposed' : 'memory_saved',
      `[${normalizedKind}] ${entry.title}${status === 'pending_review' ? ' (awaiting human review)' : ''}${redactTag}`
    );
    this.save();
    return entry;
  }

  correct(oldId, { title, content, tags = [], errorCode, patchRef, fixCommand, reason = '', tool = 'codex', teammate = 'Rohan Das' }) {
    const oldMem = this.state.memories.find((m) => m.id === oldId);
    if (!oldMem) throw new Error(`Memory ${oldId} not found`);

    const scrubbed = redactValue({
      title: title || `${oldMem.title} (Corrected)`,
      content: String(content || ''),
      reason: reason || 'Previous fix stopped working.',
      fixCommand: fixCommand ?? oldMem.fixCommand ?? '',
      errorCode: errorCode ?? oldMem.errorCode ?? '',
      teammate,
      tags: [...new Set([...(oldMem.tags || []), ...tags.map((t) => String(t).toLowerCase())])],
    });
    const safe = scrubbed.value;

    const replacement = {
      id: generateId(oldMem.kind === 'skill' ? 'skl' : 'mem'),
      space: this.space,
      kind: oldMem.kind,
      status: oldMem.kind === 'skill' && this.state.reviewMode ? 'pending_review' : 'approved',
      task: oldMem.task || '',
      title: safe.title,
      content: safe.content,
      outcome: 'pass',
      tags: safe.tags,
      errorCode: safe.errorCode,
      patchRef: patchRef ?? oldMem.patchRef ?? '',
      fixCommand: safe.fixCommand,
      filesTouched: oldMem.filesTouched || [],
      tool,
      teammate: safe.teammate,
      source: 'correct()',
      createdAt: nowIso(),
      updatedAt: nowIso(),
      corrects: oldMem.id,
      correctionReason: safe.reason,
      supersededBy: null,
      redactionCount: scrubbed.redactionCount,
      redactionTypes: scrubbed.redactionTypes,
    };

    if (scrubbed.redactionCount > 0) {
      this.state.redactionTotal = (this.state.redactionTotal || 0) + scrubbed.redactionCount;
    }

    oldMem.status = 'superseded';
    oldMem.supersededBy = replacement.id;
    oldMem.supersededReason = safe.reason;
    oldMem.updatedAt = nowIso();

    this.state.memories.unshift(replacement);
    this.logAudit(
      safe.teammate,
      tool,
      'memory_corrected',
      `correct() superseded "${oldMem.title}" -> "${replacement.title}"`
    );
    this.save();
    return { superseded: oldMem, replacement };
  }

  forget(id, actor = 'admin', tool = 'mcp') {
    const idx = this.state.memories.findIndex((m) => m.id === id);
    if (idx === -1) throw new Error(`Memory ${id} not found`);
    const [removed] = this.state.memories.splice(idx, 1);
    this.logAudit(actor, tool, 'memory_forgotten', `Removed memory "${removed.title}" (${id})`);
    this.save();
    return { deleted: true, id, title: removed.title };
  }

  fetch(id) {
    const mem = this.state.memories.find((m) => m.id === id);
    if (mem) return { found: true, type: 'memory', record: mem };
    const ho = this.state.handoffs.find((h) => h.id === id);
    if (ho) return { found: true, type: 'handoff', record: ho };
    return { found: false, id };
  }

  search(query, { kind = null, includeSuperseded = true, limit = 8 } = {}) {
    const q = String(query || '').trim();
    const candidates = this.state.memories.filter((m) => {
      if (kind && m.kind !== kind) return false;
      if (!includeSuperseded && m.status === 'superseded') return false;
      return true;
    });

    const scored = candidates
      .map((m) => {
        const hay = [m.title, m.content, (m.tags || []).join(' '), m.errorCode, m.fixCommand, m.incidentCode, m.task]
          .filter(Boolean)
          .join(' ');
        const { score, matchedTerms } = q ? computeSimilarity(q, hay) : { score: 0.5, matchedTerms: [] };
        return { ...m, score: Number(score.toFixed(3)), matchedTerms };
      })
      .filter((m) => !q || m.score > 0.12)
      .sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);

    return {
      space: this.space,
      query: q,
      total: scored.length,
      results: scored,
    };
  }

  listMemories({ kind = null, status = null } = {}) {
    return this.state.memories.filter((m) => {
      if (kind && m.kind !== kind) return false;
      if (status && m.status !== status) return false;
      return true;
    });
  }

  saveHandoff({ done = [], next = [], broken = [], tool = 'claude-code', teammate = 'Arjun Sen', summary = '', filesTouched = [] }) {
    const scrubbed = redactValue({
      summary: summary || (done[0] ? `Completed: ${done[0]}` : 'Session handoff'),
      done: Array.isArray(done) ? done.filter(Boolean) : [String(done)],
      next: Array.isArray(next) ? next.filter(Boolean) : [String(next)],
      broken: Array.isArray(broken) ? broken.filter(Boolean) : [String(broken)],
      filesTouched: Array.isArray(filesTouched) ? filesTouched : [],
      teammate,
    });
    const safe = scrubbed.value;
    if (scrubbed.redactionCount > 0) {
      this.state.redactionTotal = (this.state.redactionTotal || 0) + scrubbed.redactionCount;
    }

    const handoff = {
      id: generateId('ho'),
      space: this.space,
      tool,
      teammate: safe.teammate,
      summary: safe.summary,
      done: safe.done,
      next: safe.next,
      broken: safe.broken,
      filesTouched: safe.filesTouched,
      redactionCount: scrubbed.redactionCount,
      createdAt: nowIso(),
    };
    this.state.handoffs.unshift(handoff);
    this.logAudit(
      safe.teammate,
      tool,
      'handoff_saved',
      `Session handoff from ${tool} (${handoff.done.length} done, ${handoff.next.length} next, ${handoff.broken.length} broken)`
    );
    this.save();
    return handoff;
  }

  briefing(task = '', { tool = 'cursor', teammate = 'Priya Mukherjee', tokenCap } = {}) {
    const matches = task
      ? this.search(task, { limit: 20 }).results
      : this.state.memories.map((m) => ({ ...m, score: 0.5 }));

    const brief = assembleBriefing({
      space: this.space,
      task,
      reviewMode: this.state.reviewMode,
      matches,
      latestHandoff: this.state.handoffs[0] || null,
      requestedBy: { teammate, tool },
      tokenCap,
    });

    if (task) {
      this.logAudit(
        teammate,
        tool,
        'briefing_read',
        `briefing("${redactText(task.slice(0, 56)).text}") -> ${brief.deadEnds.length} dead ends, ${brief.approvedSkills.length} approved, ${brief.pendingSkills.length} pending (${brief.estimatedTokens} tok)`
      );
      this.save();
    }
    return brief;
  }

  ask(question) {
    const res = this.search(question, { limit: 4 });
    if (res.results.length === 0) {
      return {
        space: this.space,
        question,
        answer: 'No verified memory in this project space supports an answer yet.',
        sources: [],
      };
    }
    const top = res.results[0];
    const lines = res.results.map(
      (r) => `- [${r.kind}/${r.status}] ${r.title} (${r.tool}, ${r.teammate}): ${r.content}`
    );
    return {
      space: this.space,
      question,
      answer:
        top.kind === 'incident'
          ? `This looks like ${top.dayLabel || 'a past outage'} (${top.incidentCode || top.id}): ${top.title}. Fix: ${top.fixCommand || top.content}`
          : `Based on ${res.results.length} stored memory record(s):\n${lines.join('\n')}`,
      sources: res.results,
    };
  }

  onCallMatch(alertText) {
    const hits = this.search(alertText, { kind: 'incident', limit: 3 }).results;
    if (hits.length === 0 || hits[0].score < 0.2) {
      return {
        matched: false,
        alert: redactText(alertText).text,
        message: 'No similar past outage found in shared project memory. Consider recording resolution once fixed.',
        candidates: [],
      };
    }
    const best = hits[0];
    const confidence = Math.min(98, Math.max(54, Math.round(best.score * 100)));
    const reason =
      best.matchedTerms && best.matchedTerms.length > 0
        ? `Matched on: ${best.matchedTerms.slice(0, 6).join(', ')}`
        : 'Matched incident tags and error signature.';

    this.logAudit(
      'on-call-agent',
      'opencode',
      'incident_recalled',
      `Matched alert to ${best.incidentCode || best.id} (${confidence}% match): ${best.title}`
    );
    this.save();
    return {
      matched: true,
      alert: redactText(alertText).text,
      confidence,
      similarityExplanation: reason,
      matchedTerms: best.matchedTerms || [],
      headline: `This looks like ${best.dayLabel || 'a previous outage'} — ${best.incidentCode || best.id}`,
      incident: best,
      recommendedStep: best.fixCommand || best.content,
      candidates: hits,
    };
  }

  recordDemoMetrics({ mode, run }) {
    if (mode === 'baseline') this.state.metrics.baselineRun = run;
    if (mode === 'memory_on') this.state.metrics.memoryOnRun = run;
    if (mode === 'corrected') this.state.metrics.correctedRun = run;
    this.state.metrics.history.unshift({ ...run, mode, recordedAt: nowIso() });
    if (this.state.metrics.history.length > 20) this.state.metrics.history.length = 20;
    this.save();
  }

  getSavingsSummary() {
    const base = this.state.metrics.baselineRun;
    const mem = this.state.metrics.memoryOnRun;
    if (!base || !mem) return null;
    const tokensSaved = Math.max(0, base.tokens - mem.tokens);
    const stepsSaved = Math.max(0, base.steps - mem.steps);
    const msSaved = Math.max(0, base.durationMs - mem.durationMs);
    const minutesSaved = Number((msSaved / 60000).toFixed(4));
    const deadEndsSkipped = Math.max(0, base.failedAttempts - mem.failedAttempts);
    const tokenSavingsPct = base.tokens > 0 ? Math.round((tokensSaved / base.tokens) * 100) : 0;
    const stepSavingsPct = base.steps > 0 ? Math.round((stepsSaved / base.steps) * 100) : 0;
    return {
      tokensSaved,
      tokenSavingsPct,
      stepsSaved,
      stepSavingsPct,
      msSaved,
      minutesSaved,
      deadEndsSkipped,
      reusedEntryId: mem.appliedSkillId || null,
      measurementMethod: 'measured_bytes_div_4_plus_real_node_test_timing',
      headline: `Same task: ${base.steps} steps -> ${mem.steps} steps (${stepSavingsPct}% fewer), ${(base.durationMs / 1000).toFixed(2)}s -> ${(mem.durationMs / 1000).toFixed(2)}s, ${base.tokens} tokens -> ${mem.tokens} tokens (${tokenSavingsPct}% fewer).`,
      baseline: base,
      memoryOn: mem,
    };
  }

  getSnapshot() {
    return {
      space: this.space,
      reviewMode: this.state.reviewMode,
      redactionTotal: this.state.redactionTotal || 0,
      keys: this.state.keys.map((k) => this.sanitizeKey(k)),
      memories: this.state.memories,
      handoffs: this.state.handoffs,
      auditLog: this.state.auditLog,
      metrics: {
        ...this.state.metrics,
        savings: this.getSavingsSummary(),
      },
      counts: {
        totalMemories: this.state.memories.length,
        deadEnds: this.state.memories.filter((m) => m.kind === 'dead_end').length,
        approvedSkills: this.state.memories.filter((m) => m.kind === 'skill' && m.status === 'approved').length,
        pendingReview: this.state.memories.filter((m) => m.kind === 'skill' && m.status === 'pending_review').length,
        superseded: this.state.memories.filter((m) => m.status === 'superseded').length,
        incidents: this.state.memories.filter((m) => m.kind === 'incident').length,
        handoffs: this.state.handoffs.length,
      },
    };
  }
}
