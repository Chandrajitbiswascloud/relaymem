#!/usr/bin/env node
/**
 * Reproducible demo runner & CLI benchmark (`npm run demo`).
 * - Exports `resetTargetToBuggy`, `runAgentADemo`, `runAgentBDemo`, `runCorrectFixDemo`.
 * - When executed directly, runs the full 5-step flow and writes docs/demo-results.json.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { approxTokens, redactValue, GeniffyAdapter } from './engine.js';
import { MemoryStore } from './store.js';
import { BUGGY_WEBHOOK, PATCHES } from '../demo-target/fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TARGET_DIR = path.join(__dirname, '..', 'demo-target');
const TEST_FILE = path.join(TARGET_DIR, 'webhook.test.js');
const RESULTS_FILE = path.join(__dirname, '..', 'docs', 'demo-results.json');

export const TASK_TEXT = 'Fix ERR_WEBHOOK_INVALID_SIGNATURE failing on UPI payment webhook payloads';

const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT
);

function isDirWritable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function getTargetPaths() {
  if (!IS_SERVERLESS && isDirWritable(TARGET_DIR)) {
    return {
      dir: TARGET_DIR,
      webhookFile: path.join(TARGET_DIR, 'webhook.js'),
      testFile: TEST_FILE,
    };
  }
  const dir = path.join(os.tmpdir(), 'relaymem-demo-target');
  fs.mkdirSync(dir, { recursive: true });
  const pkgFile = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgFile)) {
    fs.writeFileSync(pkgFile, '{"type":"module"}\n', 'utf8');
  }
  const testFile = path.join(dir, 'webhook.test.js');
  if (!fs.existsSync(testFile)) {
    fs.copyFileSync(TEST_FILE, testFile);
  }
  const webhookFile = path.join(dir, 'webhook.js');
  if (!fs.existsSync(webhookFile)) {
    fs.writeFileSync(webhookFile, BUGGY_WEBHOOK, 'utf8');
  }
  return { dir, webhookFile, testFile };
}

function applyPatch(name) {
  const { webhookFile } = getTargetPaths();
  fs.writeFileSync(webhookFile, PATCHES[name], 'utf8');
  return PATCHES[name];
}

function runTargetTests({ rotation = false } = {}) {
  const start = Date.now();
  const { testFile } = getTargetPaths();
  const childEnv = { ...process.env, WEBHOOK_ROTATION_TEST: rotation ? '1' : '0' };
  delete childEnv.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', testFile], {
    env: childEnv,
    encoding: 'utf8',
    timeout: 10000,
  });
  const durationMs = Date.now() - start;
  const output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  const passMatch = output.match(/# pass (\d+)/);
  const failMatch = output.match(/# fail (\d+)/);
  return {
    passed: res.status === 0,
    exitCode: res.status,
    passCount: passMatch ? Number(passMatch[1]) : 0,
    failCount: failMatch ? Number(failMatch[1]) : 0,
    durationMs,
    output: output.slice(0, 1400),
  };
}

export function resetTargetToBuggy() {
  const { webhookFile } = getTargetPaths();
  fs.writeFileSync(webhookFile, BUGGY_WEBHOOK, 'utf8');
  return { reset: true, file: 'demo-target/webhook.js' };
}

export async function runAgentADemo(adapter) {
  const startAll = Date.now();
  const timeline = [];
  let tokens = 0;
  let steps = 0;
  let failedAttempts = 0;

  resetTargetToBuggy();
  const testSrc = fs.readFileSync(getTargetPaths().testFile, 'utf8');
  const baselineTest = runTargetTests();
  const step1Tok = approxTokens(TASK_TEXT + BUGGY_WEBHOOK + testSrc + baselineTest.output);
  steps += 2;
  tokens += step1Tok;
  timeline.push({
    step: 1,
    action: 'Re-read webhook module & reproduce failure (Memory OFF)',
    tool: 'claude-code',
    status: 'reproduced',
    tokens: step1Tok,
    detail: `Blank session: no briefing loaded. Baseline tests: ${baselineTest.passCount} passed, ${baselineTest.failCount} failed.`,
    durationMs: baselineTest.durationMs,
  });

  const fix1Src = applyPatch('fix1-failed.js');
  const test1 = runTargetTests();
  const step2Tok = approxTokens(fix1Src + test1.output);
  steps += 2;
  failedAttempts += 1;
  tokens += step2Tok;
  const deadEnd1 = (
    await adapter.remember({
      kind: 'dead_end',
      task: TASK_TEXT,
      attemptedFix: 'patches/fix1-failed.js (sort JSON keys + lowercase hex)',
      outcome: 'fail',
      title: 'Dead End: Sorting JSON keys & lowercasing v1 signature',
      content:
        'Tried normalizing signature casing and sorting parsedBody keys before JSON.stringify(). Still fails ERR_WEBHOOK_INVALID_SIGNATURE because pretty-printed whitespace and original key order differ from raw bytes.',
      tags: ['webhook', 'hmac', 'err_webhook_invalid_signature', 'dead-end', 'json-stringify'],
      errorCode: 'ERR_WEBHOOK_INVALID_SIGNATURE',
      patchRef: 'patches/fix1-failed.js',
      filesTouched: ['demo-target/webhook.js'],
      tool: 'claude-code',
      teammate: 'Arjun Sen',
    })
  ).entry;
  timeline.push({
    step: 2,
    action: 'Attempt Fix #1: Sort JSON keys + lowercase hex',
    tool: 'claude-code',
    status: 'failed',
    tokens: step2Tok,
    detail: `FAILED (${test1.passCount} pass / ${test1.failCount} fail) — recorded dead end ${deadEnd1.id}`,
    memoryId: deadEnd1.id,
    durationMs: test1.durationMs,
  });

  const fix2Src = applyPatch('fix2-failed.js');
  const test2 = runTargetTests();
  const step3Tok = approxTokens(fix2Src + test2.output);
  steps += 2;
  failedAttempts += 1;
  tokens += step3Tok;
  const deadEnd2 = (
    await adapter.remember({
      kind: 'dead_end',
      task: TASK_TEXT,
      attemptedFix: 'patches/fix2-failed.js (900s skew tolerance without rawBody)',
      outcome: 'fail',
      title: 'Dead End: Increasing skew tolerance to 900s without rawBody HMAC',
      content:
        'Tried widening toleranceSeconds to 900s and switching to timingSafeEqual while still hashing JSON.stringify(parsedBody). Clock skew passed, but pretty-printed payloads still failed HMAC verification.',
      tags: ['webhook', 'hmac', 'err_webhook_invalid_signature', 'clock-skew', 'dead-end'],
      errorCode: 'ERR_WEBHOOK_INVALID_SIGNATURE',
      patchRef: 'patches/fix2-failed.js',
      filesTouched: ['demo-target/webhook.js'],
      tool: 'claude-code',
      teammate: 'Arjun Sen',
    })
  ).entry;
  timeline.push({
    step: 3,
    action: 'Attempt Fix #2: Widen timestamp tolerance to 900s',
    tool: 'claude-code',
    status: 'failed',
    tokens: step3Tok,
    detail: `FAILED (${test2.passCount} pass / ${test2.failCount} fail) — recorded dead end ${deadEnd2.id}`,
    memoryId: deadEnd2.id,
    durationMs: test2.durationMs,
  });

  const fix3Src = applyPatch('fix3-working.js');
  const test3 = runTargetTests();
  const step4Tok = approxTokens(fix3Src + test3.output);
  steps += 2;
  tokens += step4Tok;
  const skill = (
    await adapter.remember({
      kind: 'skill',
      task: TASK_TEXT,
      attemptedFix: 'patches/fix3-working.js (exact rawBody Buffer HMAC + abs skew + timingSafeEqual)',
      outcome: test3.passed ? 'pass' : 'fail',
      title: 'Verify payment webhooks over exact rawBody Buffer + abs(skew) + timingSafeEqual',
      content:
        'Compute HMAC-SHA256 over Buffer.concat([`${ts}.`, rawBodyBuffer]), enforce Math.abs(nowSec - ts) <= 300, normalize hex casing, and compare decoded Buffers with crypto.timingSafeEqual.',
      tags: ['webhook', 'hmac', 'err_webhook_invalid_signature', 'raw-body', 'upi', 'fix'],
      errorCode: 'ERR_WEBHOOK_INVALID_SIGNATURE',
      patchRef: 'patches/fix3-working.js',
      fixCommand: 'Hash Buffer.concat([Buffer.from(`${ts}.`), rawBuffer]) and compare hex Buffers with timingSafeEqual.',
      filesTouched: ['demo-target/webhook.js'],
      tool: 'claude-code',
      teammate: 'Arjun Sen',
    })
  ).entry;
  timeline.push({
    step: 4,
    action: 'Attempt Fix #3: HMAC over exact rawBody Buffer + timingSafeEqual',
    tool: 'claude-code',
    status: test3.passed ? 'passed' : 'failed',
    tokens: step4Tok,
    detail: test3.passed
      ? `PASSED (${test3.passCount}/${test3.passCount} tests) — saved learned skill ${skill.id} (${skill.status})`
      : `FAILED (${test3.failCount} failed)`,
    memoryId: skill.id,
    skillStatus: skill.status,
    durationMs: test3.durationMs,
  });

  const handoff = (
    await adapter.handoff({
      summary: 'Fixed UPI webhook HMAC verification (single v1 secret) in demo-target/webhook.js',
      done: [
        'Reproduced ERR_WEBHOOK_INVALID_SIGNATURE on pretty-printed & skewed payloads',
        'Recorded 2 dead ends (key sorting, 900s skew without rawBody)',
        `Verified Fix #3 passes ${test3.passCount}/${test3.passCount} webhook unit tests`,
      ],
      next: [
        skill.status === 'pending_review'
          ? `Human review needed: approve learned skill "${skill.id}" before teammates auto-apply it`
          : 'Re-run Cursor agent on fresh branch to verify cross-tool recall',
        'Check if dual-secret rotation header (multiple v1= entries) is enabled in staging',
      ],
      broken: [
        'Dual-secret rotation (comma-separated multiple v1= signatures) is not yet tested',
      ],
      filesTouched: ['demo-target/webhook.js', 'demo-target/webhook.test.js'],
      tool: 'claude-code',
      teammate: 'Arjun Sen',
    })
  ).entry;

  const run = {
    agent: 'Agent A (Claude Code)',
    tool: 'claude-code',
    teammate: 'Arjun Sen',
    memoryEnabled: false,
    measurementMethod: 'exact_bytes_div_4',
    steps,
    failedAttempts,
    tokens,
    durationMs: Date.now() - startAll,
    passed: test3.passed,
    passCount: test3.passCount,
    skillId: skill.id,
    skillStatus: skill.status,
    handoffId: handoff.id,
    timeline,
  };

  adapter.store.recordDemoMetrics({ mode: 'baseline', run });
  return run;
}

export async function runAgentBDemo(adapter, { tool = 'cursor', teammate = 'Priya Mukherjee' } = {}) {
  const startAll = Date.now();
  const timeline = [];
  let tokens = 0;
  let steps = 0;
  const failedAttempts = 0;

  resetTargetToBuggy();

  const brief = await adapter.briefing(TASK_TEXT, { tool, teammate });
  const briefTok = approxTokens(
    JSON.stringify({
      safetyNotice: brief.safetyNotice,
      summary: brief.summary,
      deadEnds: brief.deadEnds,
      approvedSkills: brief.approvedSkills,
      pendingSkills: brief.pendingSkills,
      supersededFixes: brief.supersededFixes,
      latestHandoff: brief.latestHandoff,
    })
  );
  steps += 1;
  tokens += briefTok;

  timeline.push({
    step: 1,
    action: `briefing() loaded in fresh ${tool} session (Memory ON)`,
    tool,
    status: 'recalled',
    tokens: briefTok,
    detail: `Found ${brief.deadEnds.length} dead end(s), ${brief.approvedSkills.length} approved skill(s), ${brief.pendingSkills.length} pending review, ${brief.supersededFixes.length} superseded fix(es).`,
    briefSummary: brief.summary,
  });

  const skippedIds = brief.deadEnds.map((d) => d.id);
  if (brief.deadEnds.length > 0) {
    timeline.push({
      step: 2,
      action: `Skipped ${brief.deadEnds.length} known dead end(s) without retrying`,
      tool,
      status: 'skipped',
      tokens: 0,
      detail: brief.deadEnds.map((d) => d.title).join(' • '),
      skippedIds,
    });
  }

  const latestApproved = brief.approvedSkills[0] || null;
  const latestPending = brief.pendingSkills[0] || null;
  let chosenPatch = 'fix3-working.js';
  let usedRotation = false;
  const appliedSkill = latestApproved;

  if (!latestApproved && latestPending && adapter.store.state.reviewMode) {
    return {
      agent: `Agent B (${tool})`,
      tool,
      teammate,
      memoryEnabled: true,
      blockedByReview: true,
      measurementMethod: 'exact_bytes_div_4',
      steps: steps + 1,
      failedAttempts: 0,
      tokens,
      durationMs: Date.now() - startAll,
      passed: false,
      passCount: 0,
      pendingSkillId: latestPending.id,
      timeline: [
        ...timeline,
        {
          step: 3,
          action: 'Review Gate paused auto-apply',
          tool,
          status: 'blocked_review',
          tokens: 0,
          detail: `Learned skill "${latestPending.title}" (${latestPending.id}) awaits human approval. Approve it in Review Queue first.`,
          memoryId: latestPending.id,
        },
      ],
    };
  }

  if (latestApproved && latestApproved.patchRef === 'patches/fix4-corrected.js') {
    chosenPatch = 'fix4-corrected.js';
    usedRotation = true;
  }

  const patchSrc = applyPatch(chosenPatch);
  const testRes = runTargetTests({ rotation: usedRotation });
  const step3Tok = approxTokens(patchSrc + testRes.output);
  steps += 2;
  tokens += step3Tok;

  timeline.push({
    step: 3,
    action: appliedSkill
      ? `Applied approved skill directly (${chosenPatch})`
      : `Applied working fix directly (${chosenPatch})`,
    tool,
    status: testRes.passed ? 'passed' : 'failed',
    tokens: step3Tok,
    detail: testRes.passed
      ? `PASSED on Attempt #1 (${testRes.passCount}/${testRes.passCount} tests) — 0 dead ends retried!`
      : `FAILED (${testRes.failCount} failed)`,
    memoryId: appliedSkill?.id || null,
    durationMs: testRes.durationMs,
  });

  const handoff = (
    await adapter.handoff({
      summary: `${tool} resolved UPI webhook bug on first try using shared memory`,
      done: [
        `Loaded briefing() in ${tool} and skipped ${brief.deadEnds.length} dead ends`,
        `Applied ${chosenPatch} and passed ${testRes.passCount}/${testRes.passCount} tests on attempt #1`,
      ],
      next: usedRotation
        ? ['Monitor production webhook 401 rate after dual-secret rollout']
        : ['Test dual-secret rotation header (WEBHOOK_ROTATION_TEST=1) in staging'],
      broken: usedRotation ? [] : ['Dual-secret rotation still unverified'],
      filesTouched: ['demo-target/webhook.js'],
      tool,
      teammate,
    })
  ).entry;

  const run = {
    agent: `Agent B (${tool})`,
    tool,
    teammate,
    memoryEnabled: true,
    blockedByReview: false,
    measurementMethod: 'exact_bytes_div_4',
    steps,
    failedAttempts,
    tokens,
    durationMs: Date.now() - startAll,
    passed: testRes.passed,
    passCount: testRes.passCount,
    deadEndsSkipped: brief.deadEnds.length,
    appliedPatch: chosenPatch,
    appliedSkillId: appliedSkill?.id || null,
    handoffId: handoff.id,
    timeline,
  };

  adapter.store.recordDemoMetrics({ mode: 'memory_on', run });
  return run;
}

export async function runCorrectFixDemo(adapter, { tool = 'codex', teammate = 'Rohan Das' } = {}) {
  const startAll = Date.now();
  const timeline = [];

  const existingSkill = adapter.store.state.memories.find(
    (m) => m.kind === 'skill' && m.status !== 'superseded' && m.patchRef === 'patches/fix3-working.js'
  );

  applyPatch('fix3-working.js');
  const failingRotation = runTargetTests({ rotation: true });
  timeline.push({
    step: 1,
    action: 'Staging enabled dual-secret rotation — Fix #3 now fails!',
    tool,
    status: 'failed',
    detail: `WEBHOOK_ROTATION_TEST=1 -> ${failingRotation.passCount} passed, ${failingRotation.failCount} failed. Single v1= parser drops rotated key!`,
    durationMs: failingRotation.durationMs,
  });

  applyPatch('fix4-corrected.js');
  const fixedRotation = runTargetTests({ rotation: true });

  let correctionResult;
  if (existingSkill) {
    correctionResult = await adapter.correct(existingSkill.id, {
      title: 'Verify payment webhooks over rawBody Buffer WITH dual-secret rotation (v2)',
      content:
        'Fix #3 broke when the gateway started sending multiple comma-separated v1= signatures during secret rotation. Parse ALL v1= entries into candidateSigs[], hash exact rawBody Buffer once, and pass if ANY candidate matches via crypto.timingSafeEqual.',
      tags: ['webhook', 'hmac', 'rotation', 'dual-secret', 'raw-body', 'v2'],
      errorCode: 'ERR_WEBHOOK_INVALID_SIGNATURE',
      patchRef: 'patches/fix4-corrected.js',
      fixCommand: 'Iterate all v1= header tokens and verify against exact rawBody Buffer HMAC with timingSafeEqual.',
      reason: 'Gateway rolled out dual-secret rotation (multiple v1= signatures in one header); Object.fromEntries overwrote the active signature.',
      tool,
      teammate,
    });
    timeline.push({
      step: 2,
      action: `Called correct(${existingSkill.id})`,
      tool,
      status: 'corrected',
      detail: `Marked Fix #3 as SUPERSEDED and saved Fix #4 (${correctionResult.replacement.id}, status: ${correctionResult.replacement.status}).`,
      supersededId: existingSkill.id,
      replacementId: correctionResult.replacement.id,
    });
  } else {
    const entry = (
      await adapter.remember({
        kind: 'skill',
        task: TASK_TEXT,
        outcome: fixedRotation.passed ? 'pass' : 'fail',
        title: 'Verify payment webhooks over rawBody Buffer WITH dual-secret rotation (v2)',
        content:
          'Parse ALL comma-separated v1= entries into candidateSigs[], hash exact rawBody Buffer once, and compare each via crypto.timingSafeEqual.',
        tags: ['webhook', 'hmac', 'rotation', 'dual-secret', 'raw-body', 'v2'],
        errorCode: 'ERR_WEBHOOK_INVALID_SIGNATURE',
        patchRef: 'patches/fix4-corrected.js',
        tool,
        teammate,
      })
    ).entry;
    correctionResult = { superseded: null, replacement: entry };
    timeline.push({
      step: 2,
      action: 'Saved Fix #4 (no prior Fix #3 found to supersede)',
      tool,
      status: 'corrected',
      detail: `Saved ${entry.id} (${entry.status}).`,
    });
  }

  timeline.push({
    step: 3,
    action: 'Verified Fix #4 against rotation test suite',
    tool,
    status: fixedRotation.passed ? 'passed' : 'failed',
    detail: fixedRotation.passed
      ? `PASSED (${fixedRotation.passCount}/${fixedRotation.passCount} tests including dual-secret rotation!)`
      : `FAILED (${fixedRotation.failCount} failed)`,
    durationMs: fixedRotation.durationMs,
  });

  const handoff = (
    await adapter.handoff({
      summary: 'Superseded Fix #3 via correct() after dual-secret rotation broke webhooks',
      done: [
        'Reproduced rotation regression with WEBHOOK_ROTATION_TEST=1',
        'Called correct() to mark old fix superseded and record Fix #4',
        `Verified Fix #4 passes ${fixedRotation.passCount}/${fixedRotation.passCount} tests`,
      ],
      next: [
        correctionResult.replacement.status === 'pending_review'
          ? 'Human review: approve Fix #4 in Review Queue before teammates pull it'
          : 'Deploy Fix #4 to staging and monitor 401 rate',
      ],
      broken: [],
      filesTouched: ['demo-target/webhook.js', 'demo-target/webhook.test.js'],
      tool,
      teammate,
    })
  ).entry;

  const run = {
    agent: `On-Call Patch (${tool})`,
    tool,
    teammate,
    passed: fixedRotation.passed,
    passCount: fixedRotation.passCount,
    durationMs: Date.now() - startAll,
    supersededId: correctionResult.superseded?.id || null,
    replacementId: correctionResult.replacement.id,
    replacementStatus: correctionResult.replacement.status,
    handoffId: handoff.id,
    timeline,
  };

  adapter.store.recordDemoMetrics({ mode: 'corrected', run });
  return run;
}

// ---------------------------------------------------------------------------
// CLI Entrypoint (`npm run demo`)
// ---------------------------------------------------------------------------

async function runCli() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaymem-demo-'));
  const store = new MemoryStore(path.join(tempDir, 'demo-store.json'), 'kolkata-fintech-api');
  const adapter = new GeniffyAdapter(store, { apiKey: '' });

  console.log('\n====================================================================');
  console.log('  RelayMem — Shared Memory for Coding Agents (Reproducible Demo)');
  console.log('====================================================================\n');

  console.log('[1/5] Running Agent A (Claude Code, Memory OFF)...');
  const runA = await runAgentADemo(adapter);
  console.log(`      Steps: ${runA.steps} | Failed dead ends: ${runA.failedAttempts} | Tokens (measured): ${runA.tokens} | Time: ${runA.durationMs}ms`);
  console.log(`      Proposed skill: ${runA.skillId} (status: ${runA.skillStatus}) | Handoff: ${runA.handoffId}`);

  console.log('\n[2/5] Checking Review Gate with fresh Agent B (Cursor) BEFORE approval...');
  const blocked = await runAgentBDemo(adapter, { tool: 'cursor', teammate: 'Priya Mukherjee' });
  console.log(`      Blocked by Review Gate: ${blocked.blockedByReview ? 'YES (unapproved skill NOT auto-applied)' : 'NO'}`);

  console.log(`\n[3/5] Human reviewer approves ${runA.skillId}...`);
  store.reviewSkill(runA.skillId, 'approved', 'Priya Mukherjee', 'Verified against webhook unit tests.');
  console.log('      Status updated: approved');

  console.log('\n[4/5] Running fresh Agent B (Cursor, Memory ON)...');
  const runB = await runAgentBDemo(adapter, { tool: 'cursor', teammate: 'Priya Mukherjee' });
  console.log(`      Steps: ${runB.steps} | Failed dead ends: ${runB.failedAttempts} | Dead ends skipped: ${runB.deadEndsSkipped} | Tokens (measured): ${runB.tokens} | Time: ${runB.durationMs}ms`);

  console.log('\n[5/5] Triggering dual-secret rotation regression & correct() (Codex)...');
  const corr = await runCorrectFixDemo(adapter, { tool: 'codex', teammate: 'Rohan Das' });
  console.log(`      Superseded: ${corr.supersededId} -> Replacement: ${corr.replacementId} (${corr.passCount} tests pass)`);

  resetTargetToBuggy();

  const savings = store.getSavingsSummary();
  console.log('\n--------------------------------------------------------------------');
  console.log('  HEADLINE RESULT (measured from actual file/test/briefing bytes / 4)');
  console.log(`  ${savings.headline}`);
  console.log(`  Dead ends skipped: ${savings.deadEndsSkipped} | Reused skill: ${savings.reusedEntryId}`);
  console.log('--------------------------------------------------------------------\n');

  const oncall = store.onCallMatch('P99 latency spike 19s and 502 Bad Gateway on /api/upi/callback — ERR_PGBOUNCER_TIMEOUT');
  console.log(`  [Stretch On-Call Recall] ${oncall.headline} (${oncall.confidence}% match)`);
  console.log(`  ${oncall.similarityExplanation}\n`);

  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true });
  const payload = redactValue({
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    space: store.space,
    measurementMethod: 'exact_bytes_div_4_no_synthetic_llm_overhead',
    note: 'Token counts reflect real bytes read/written (code, test TAP outputs, briefing JSON) divided by 4. Wall-clock times reflect real Node.js child_process test executions.',
    savings,
    reviewGateCheck: { blockedBeforeApproval: blocked.blockedByReview },
    correctionDemo: {
      supersededId: corr.supersededId,
      replacementId: corr.replacementId,
      passCount: corr.passCount,
      passed: corr.passed,
    },
    onCallStretch: {
      matched: oncall.matched,
      confidence: oncall.confidence,
      headline: oncall.headline,
      similarityExplanation: oncall.similarityExplanation,
    },
  }).value;

  fs.writeFileSync(RESULTS_FILE, JSON.stringify(payload, null, 2), 'utf8');
  console.log('  Saved redacted raw log to: docs/demo-results.json\n');

  fs.rmSync(tempDir, { recursive: true, force: true });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli().catch((err) => {
    console.error('Demo failed:', err.message);
    process.exit(1);
  });
}
