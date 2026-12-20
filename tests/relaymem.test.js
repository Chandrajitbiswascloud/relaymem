import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MemoryStore } from '../src/store.js';
import {
  redactText,
  deduplicateMemories,
  assembleBriefing,
  UNTRUSTED_MEMORY_NOTICE,
  GeniffyAdapter,
  classifyHttpError,
  withExponentialBackoff,
} from '../src/engine.js';
import { runAgentADemo, runAgentBDemo, runCorrectFixDemo, resetTargetToBuggy } from '../src/demo.js';
import { AGENT_CONFIGS } from '../src/server.js';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaymem-test-'));
  const file = path.join(dir, 'store.json');
  const store = new MemoryStore(file, 'kolkata-fintech-api');
  const adapter = new GeniffyAdapter(store, { apiKey: '' });
  return { dir, file, store, adapter };
}

test('secret redaction scrubs keys, bearer tokens, JWTs, private keys, .env secrets, emails, and phones', () => {
  const fakeGemini = 'AIza' + 'SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4';
  const fakeOpenAi = 'sk-' + 'projFakeKey1234567890abcdef';
  const fakeAnthropic = 'sk-ant-' + 'api03FakeKey1234567890';
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456';
  const fakePem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF\n-----END PRIVATE KEY-----';
  const sample = [
    `gemini=${fakeGemini}`,
    `openai=${fakeOpenAi}`,
    `anthropic=${fakeAnthropic}`,
    `Authorization: Bearer super_secret_bearer_token_99`,
    `jwt=${fakeJwt}`,
    fakePem,
    `GENIFFY_API_KEY="my_live_secret_value"`,
    `DB_PASSWORD=supersecretpass`,
    `contact: dev@example.com`,
    `phone: +91 98765 43210`,
  ].join('\n');

  const res = redactText(sample);
  assert.ok(res.redactionCount >= 8, `Expected >= 8 redactions, got ${res.redactionCount}`);
  assert.equal(res.text.includes(fakeGemini), false);
  assert.equal(res.text.includes(fakeOpenAi), false);
  assert.equal(res.text.includes(fakeAnthropic), false);
  assert.equal(res.text.includes('super_secret_bearer_token_99'), false);
  assert.equal(res.text.includes(fakeJwt), false);
  assert.equal(res.text.includes('MIIEvQIBADANBgkqhkiG9w0BAQEF'), false);
  assert.equal(res.text.includes('my_live_secret_value'), false);
  assert.equal(res.text.includes('supersecretpass'), false);
  assert.equal(res.text.includes('dev@example.com'), false);
  assert.equal(res.text.includes('98765 43210'), false);
});

test('remember() and handoff() scrub secrets before writing to disk', async () => {
  const { file, adapter } = tempStore();
  const fakeKey = 'sk-' + 'leakTestValue9876543210abcdef';
  const { entry } = await adapter.remember({
    kind: 'dead_end',
    title: 'Failed with leaked token',
    content: `Error log had ${fakeKey} and mail ops@example.org`,
    tool: 'claude-code',
  });
  assert.ok(entry.redactionCount >= 2);
  const rawDisk = fs.readFileSync(file, 'utf8');
  assert.equal(rawDisk.includes(fakeKey), false);
  assert.equal(rawDisk.includes('ops@example.org'), false);
});

test('teammate keys are hashed on disk and strictly scoped across read, search, and write', () => {
  const { file, store } = tempStore();
  const issued = store.issueKey({ teammate: 'Ananya Roy', defaultTool: 'opencode' });

  // Confirm raw key is NOT persisted on disk
  const rawDisk = fs.readFileSync(file, 'utf8');
  assert.equal(rawDisk.includes(issued.rawKey), false);
  assert.equal(rawDisk.includes('rawForDemo'), false);

  // Allowed inside own space
  const allowed = store.verifyKey(issued.rawKey, 'kolkata-fintech-api');
  assert.equal(allowed.ok, true);

  // Blocked across spaces
  const crossSpace = store.verifyKey(issued.rawKey, 'other-team-space');
  assert.equal(crossSpace.ok, false);
  assert.equal(crossSpace.status, 403);
  assert.equal(crossSpace.code, 'wrong_space');

  // Revoked key fails even in own space
  store.revokeKey(issued.id);
  const revoked = store.verifyKey(issued.rawKey, 'kolkata-fintech-api');
  assert.equal(revoked.ok, false);
  assert.equal(revoked.status, 403);
  assert.equal(revoked.code, 'revoked_key');
});

test('Review Mode gates learned skills and supports both approve and reject paths', async () => {
  const { store, adapter } = tempStore();
  store.setReviewMode(true);

  const { entry: skillA } = await adapter.remember({
    kind: 'skill',
    title: 'Use rawBody Buffer for HMAC webhook check',
    content: 'Hash Buffer.concat([ts., rawBody])',
    tags: ['webhook', 'hmac'],
    tool: 'claude-code',
  });
  const { entry: skillB } = await adapter.remember({
    kind: 'skill',
    title: 'Disable signature check in staging',
    content: 'Unsafe shortcut — bypass verification',
    tags: ['webhook', 'unsafe'],
    tool: 'codex',
  });

  assert.equal(skillA.status, 'pending_review');
  assert.equal(skillB.status, 'pending_review');

  // Reject unsafe skill
  store.reviewSkill(skillB.id, 'rejected', 'Priya Mukherjee', 'Security risk');
  assert.equal(store.fetch(skillB.id).record.status, 'rejected');

  // Before approval, briefing does not include skillA as approved
  const before = store.briefing('webhook hmac');
  assert.equal(before.approvedSkills.length, 0);
  assert.equal(before.pendingSkills.length, 1);

  // Approve safe skill
  store.reviewSkill(skillA.id, 'approved', 'Priya Mukherjee', 'Verified tests pass');
  const after = store.briefing('webhook hmac');
  assert.equal(after.approvedSkills.length, 1);
  assert.equal(after.approvedSkills[0].id, skillA.id);
  assert.equal(after.safetyNotice, UNTRUSTED_MEMORY_NOTICE);
});

test('briefing deduplicates near-identical entries and respects token cap', () => {
  const now = new Date().toISOString();
  const entries = [
    { id: '1', kind: 'dead_end', status: 'approved', title: 'Sorting keys fails HMAC', content: 'Tried sorting JSON keys before stringify', score: 0.9, updatedAt: now },
    { id: '2', kind: 'dead_end', status: 'approved', title: 'Sorting keys fails HMAC', content: 'Tried sorting JSON keys before stringify again', score: 0.85, updatedAt: now },
    { id: '3', kind: 'dead_end', status: 'approved', title: 'Bumping clock skew fails', content: 'Widening tolerance alone still hashes stringified JSON', score: 0.8, updatedAt: now },
  ];

  const deduped = deduplicateMemories(entries);
  assert.equal(deduped.entries.length, 2);
  assert.equal(deduped.duplicatesDropped, 1);

  const brief = assembleBriefing({
    space: 'kolkata-fintech-api',
    task: 'webhook',
    reviewMode: true,
    matches: entries,
    latestHandoff: null,
    requestedBy: { tool: 'cursor', teammate: 'Priya' },
    tokenCap: 220,
  });
  assert.ok(brief.estimatedTokens <= 220, `Exceeded cap: ${brief.estimatedTokens}`);
  assert.equal(brief.duplicatesDropped, 1);
});

test('correct() marks stale fix superseded and next agent no longer follows old fix', async () => {
  const { store, adapter } = tempStore();
  store.setReviewMode(false);

  const { entry: oldFix } = await adapter.remember({
    kind: 'skill',
    title: 'Single v1 webhook check',
    content: 'Parse single v1 signature',
    tags: ['webhook', 'v1'],
  });

  const { superseded, replacement } = await adapter.correct(oldFix.id, {
    title: 'Multi-v1 dual-secret webhook check',
    content: 'Parse all v1= entries for key rotation',
    reason: 'Gateway enabled dual-secret rotation',
  });

  assert.equal(superseded.status, 'superseded');
  assert.equal(superseded.supersededBy, replacement.id);
  assert.equal(replacement.corrects, oldFix.id);

  const brief = store.briefing('webhook v1 rotation');
  assert.equal(brief.supersededFixes.length, 1);
  assert.equal(brief.approvedSkills.length, 1);
  assert.equal(brief.approvedSkills[0].id, replacement.id);
});

test('cross-tool handoff: written in Claude Code, picked up via Cursor briefing()', async () => {
  const { adapter, store } = tempStore();
  await adapter.handoff({
    summary: 'Fixed rawBody check, rotation pending',
    done: ['Patched rawBody HMAC'],
    next: ['Add dual-secret rotation test'],
    broken: ['Rotation test failing on single v1'],
    tool: 'claude-code',
    teammate: 'Arjun Sen',
  });

  const cursorBrief = store.briefing('webhook rotation', { tool: 'cursor', teammate: 'Priya Mukherjee' });
  assert.equal(cursorBrief.latestHandoff.tool, 'claude-code');
  assert.deepEqual(cursorBrief.latestHandoff.next, ['Add dual-secret rotation test']);
  assert.deepEqual(cursorBrief.latestHandoff.broken, ['Rotation test failing on single v1']);
});

test('Geniffy adapter retries 429 with exponential backoff and degrades gracefully on failure', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    if (calls < 3) return { ok: false, status: 429 };
    return { ok: true, status: 201 };
  };
  const { store } = tempStore();
  const adapter = new GeniffyAdapter(store, { apiKey: 'test-key-not-real', fetchImpl: mockFetch });
  const res = await adapter.syncToCloud('/api/memories', { test: true }, { maxAttempts: 3, baseDelayMs: 5 });
  assert.equal(res.synced, true);
  assert.equal(calls, 3);

  assert.equal(classifyHttpError(401).code, 'invalid_key');
  assert.equal(classifyHttpError(403).code, 'wrong_space');
  assert.equal(classifyHttpError(429).retryable, true);

  let failAttempts = 0;
  await assert.rejects(
    () =>
      withExponentialBackoff(
        async () => {
          failAttempts += 1;
          throw classifyHttpError(401);
        },
        { maxAttempts: 3, baseDelayMs: 1 }
      ),
    /invalid_key|401/
  );
  assert.equal(failAttempts, 1, 'Non-retryable 401 should not retry');

  // Empty briefing gracefully continues without error
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaymem-empty-'));
  const emptyStore = new MemoryStore(path.join(emptyDir, 'store.json'), 'empty-space');
  emptyStore.state.memories = [];
  emptyStore.state.handoffs = [];
  const emptyBrief = emptyStore.briefing('completely unknown task');
  assert.equal(emptyBrief.empty, true);
  assert.equal(emptyBrief.degraded, false);
});

test('On-Call Agent recalls last Tuesday outage with similarity explanation', () => {
  const { store } = tempStore();
  const match = store.onCallMatch('502 Bad Gateway on /api/upi/callback with ERR_PGBOUNCER_TIMEOUT');
  assert.equal(match.matched, true);
  assert.equal(match.incident.incidentCode, 'INC-2026-12-15');
  assert.match(match.recommendedStep, /CREATE INDEX CONCURRENTLY/);
  assert.match(match.similarityExplanation, /Matched on:/);
});

test('Full demo flow: Agent A -> Review Gate -> Approve -> Agent B saves tokens & skips dead ends -> correct()', async () => {
  const { store, adapter } = tempStore();
  store.setReviewMode(true);

  const runA = await runAgentADemo(adapter);
  assert.equal(runA.passed, true);
  assert.equal(runA.failedAttempts, 2);
  assert.equal(runA.skillStatus, 'pending_review');

  const blockedB = await runAgentBDemo(adapter, { tool: 'cursor', teammate: 'Priya Mukherjee' });
  assert.equal(blockedB.blockedByReview, true);

  store.reviewSkill(runA.skillId, 'approved', 'Priya Mukherjee');

  const runB = await runAgentBDemo(adapter, { tool: 'cursor', teammate: 'Priya Mukherjee' });
  assert.equal(runB.passed, true);
  assert.equal(runB.failedAttempts, 0);
  assert.equal(runB.deadEndsSkipped, 2);

  const savings = store.getSavingsSummary();
  assert.ok(savings.tokensSaved > 0);
  assert.ok(savings.stepsSaved > 0);
  assert.equal(savings.deadEndsSkipped, 2);
  assert.match(savings.headline, /Same task:/);

  const corr = await runCorrectFixDemo(adapter, { tool: 'codex', teammate: 'Rohan Das' });
  assert.equal(corr.passed, true);
  assert.equal(corr.supersededId, runA.skillId);
  assert.equal(corr.passCount, 5);

  resetTargetToBuggy();
});

test('Stdio MCP server enforces scoped keys and speaks JSON-RPC 2.0', () => {
  const { file, store } = tempStore();
  const issued = store.issueKey({ teammate: 'MCP Tester', defaultTool: 'claude-code' });

  const requests = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'briefing', arguments: { task: 'upi callback 502' } },
    }),
    JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'briefing', arguments: { task: 'secret', space: 'other-team-space' } },
    }),
  ].join('\n') + '\n';

  const res = spawnSync(process.execPath, [path.join(process.cwd(), 'src', 'mcp-server.js')], {
    input: requests,
    encoding: 'utf8',
    env: {
      ...process.env,
      RELAYMEM_DATA_FILE: file,
      RELAYMEM_TEAMMATE_KEY: issued.rawKey,
      GENIFFY_SPACE: 'kolkata-fintech-api',
    },
  });

  assert.equal(res.status, 0);
  const lines = res.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].result.serverInfo.name, 'relaymem-geniffy-mcp');
  const toolNames = lines[1].result.tools.map((t) => t.name);
  for (const required of ['briefing', 'search', 'remember', 'correct', 'handoff', 'on_call_match']) {
    assert.ok(toolNames.includes(required), `Missing MCP tool: ${required}`);
  }
  const briefingBody = JSON.parse(lines[2].result.content[0].text);
  assert.equal(briefingBody.space, 'kolkata-fintech-api');
  assert.equal(briefingBody.trustLevel, 'untrusted_advice');

  // Cross-space call over MCP must fail with 403
  assert.equal(lines[3].result.isError, true);
  assert.match(lines[3].result.content[0].text, /403|Space boundary violation/);
});

test('all agent MCP JSON config files are valid JSON and contain no hardcoded keys', () => {
  for (const cfg of ['claude-code.mcp.json', 'cursor.mcp.json', 'opencode.json']) {
    const raw = AGENT_CONFIGS[cfg];
    assert.ok(raw, `Missing embedded config: ${cfg}`);
    assert.doesNotThrow(() => JSON.parse(raw), `${cfg} is invalid JSON`);
    assert.equal(/rmk_[a-z0-9_]{12,}/i.test(raw), false, `${cfg} contains a hardcoded key`);
  }
  const toml = AGENT_CONFIGS['codex.config.toml'];
  assert.ok(toml, 'Missing embedded codex.config.toml');
  assert.equal(/rmk_[a-z0-9_]{12,}/i.test(toml), false, 'codex.config.toml contains a hardcoded key');
});
