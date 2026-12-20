/**
 * Webhook demo fixture sources (baseline buggy version + 4 candidate patches).
 * Written into demo-target/webhook.js dynamically during `npm run demo` and the live dashboard.
 */

export const BUGGY_WEBHOOK = `import crypto from 'node:crypto';

/**
 * Verifies an incoming payment webhook signature.
 * BUGGY BASELINE:
 * - Re-serializes parsed JSON instead of hashing the exact raw payload bytes
 * - Does not safely compare digests with timingSafeEqual
 * - Fails on clock skew handling
 */
export function verifyWebhook({
  rawBody,
  parsedBody,
  signatureHeader,
  secret,
  toleranceSeconds = 300,
  nowMs = Date.now(),
}) {
  if (!signatureHeader || !secret) {
    return { ok: false, error: 'ERR_WEBHOOK_MISSING_HEADER' };
  }

  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => kv.trim().split('='))
  );
  const ts = Number(parts.t);
  const sig = parts.v1;

  if (!ts || !sig) {
    return { ok: false, error: 'ERR_WEBHOOK_MALFORMED_HEADER' };
  }

  // BUG: Only checks past timestamps, not future skew
  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec - ts > toleranceSeconds) {
    return { ok: false, error: 'ERR_WEBHOOK_TIMESTAMP_EXPIRED' };
  }

  // BUG: Re-serializes parsed JSON — destroys original whitespace & key order!
  const signedPayload = \`\${ts}.\${JSON.stringify(parsedBody ?? {})}\`;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');

  if (expected !== sig) {
    return { ok: false, error: 'ERR_WEBHOOK_INVALID_SIGNATURE' };
  }

  return { ok: true, timestamp: ts };
}
`;

export const PATCHES = {
  'fix1-failed.js': `import crypto from 'node:crypto';

// DEAD END #1: Only lowercased signature & trimmed header whitespace.
// Still re-serializes parsed JSON, so pretty-printed or reordered webhook bodies fail.
export function verifyWebhook({
  rawBody,
  parsedBody,
  signatureHeader,
  secret,
  toleranceSeconds = 300,
  nowMs = Date.now(),
}) {
  if (!signatureHeader || !secret) {
    return { ok: false, error: 'ERR_WEBHOOK_MISSING_HEADER' };
  }

  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => kv.trim().split('='))
  );
  const ts = Number(parts.t);
  const sig = (parts.v1 || '').trim().toLowerCase();

  if (!ts || !sig) {
    return { ok: false, error: 'ERR_WEBHOOK_MALFORMED_HEADER' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec - ts > toleranceSeconds) {
    return { ok: false, error: 'ERR_WEBHOOK_TIMESTAMP_EXPIRED' };
  }

  // STILL BROKEN: sorting keys does not match sender's original raw bytes
  const sorted = Object.keys(parsedBody ?? {})
    .sort()
    .reduce((acc, k) => ({ ...acc, [k]: parsedBody[k] }), {});
  const signedPayload = \`\${ts}.\${JSON.stringify(sorted)}\`;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');

  if (expected !== sig) {
    return { ok: false, error: 'ERR_WEBHOOK_INVALID_SIGNATURE' };
  }

  return { ok: true, timestamp: ts };
}
`,

  'fix2-failed.js': `import crypto from 'node:crypto';

// DEAD END #2: Expanded timestamp skew tolerance to 900s and used Buffer comparison.
// Still ignores rawBody bytes and hashes JSON.stringify(parsedBody).
export function verifyWebhook({
  rawBody,
  parsedBody,
  signatureHeader,
  secret,
  toleranceSeconds = 900,
  nowMs = Date.now(),
}) {
  if (!signatureHeader || !secret) {
    return { ok: false, error: 'ERR_WEBHOOK_MISSING_HEADER' };
  }

  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => kv.trim().split('='))
  );
  const ts = Number(parts.t);
  const sig = parts.v1;

  if (!ts || !sig) {
    return { ok: false, error: 'ERR_WEBHOOK_MALFORMED_HEADER' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - ts) > toleranceSeconds) {
    return { ok: false, error: 'ERR_WEBHOOK_TIMESTAMP_EXPIRED' };
  }

  // STILL BROKEN: hashing JSON.stringify drops gateway whitespace & field ordering
  const signedPayload = \`\${ts}.\${JSON.stringify(parsedBody ?? {})}\`;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'ERR_WEBHOOK_INVALID_SIGNATURE' };
  }

  return { ok: true, timestamp: ts };
}
`,

  'fix3-working.js': `import crypto from 'node:crypto';

// WORKING FIX #3 (v1): Hash exact rawBody bytes + strict abs clock skew + timingSafeEqual.
// Note: assumes a single \`v1=\` signature. Dual-secret rotation later breaks this assumption!
export function verifyWebhook({
  rawBody,
  parsedBody,
  signatureHeader,
  secret,
  toleranceSeconds = 300,
  nowMs = Date.now(),
}) {
  if (!signatureHeader || !secret) {
    return { ok: false, error: 'ERR_WEBHOOK_MISSING_HEADER' };
  }
  if (rawBody === undefined || rawBody === null) {
    return { ok: false, error: 'ERR_WEBHOOK_MISSING_RAW_BODY' };
  }

  const parts = Object.fromEntries(
    signatureHeader.split(',').map((kv) => kv.trim().split('='))
  );
  const ts = Number(parts.t);
  const sig = (parts.v1 || '').trim().toLowerCase();

  if (!ts || !sig) {
    return { ok: false, error: 'ERR_WEBHOOK_MALFORMED_HEADER' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - ts) > toleranceSeconds) {
    return { ok: false, error: 'ERR_WEBHOOK_TIMESTAMP_EXPIRED' };
  }

  const rawBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(String(rawBody), 'utf8');
  const signedPayload = Buffer.concat([
    Buffer.from(\`\${ts}.\`, 'utf8'),
    rawBuffer,
  ]);
  const expected = crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'hex');
  const sigBuf = Buffer.from(sig, 'hex');
  if (expectedBuf.length !== sigBuf.length || !crypto.timingSafeEqual(expectedBuf, sigBuf)) {
    return { ok: false, error: 'ERR_WEBHOOK_INVALID_SIGNATURE' };
  }

  return { ok: true, timestamp: ts };
}
`,

  'fix4-corrected.js': `import crypto from 'node:crypto';

// CORRECTED FIX #4 (v2): Supports dual-secret rotation (multiple \`v1=\` entries in header)
// while keeping exact rawBody Buffer HMAC + strict abs clock skew + timingSafeEqual.
export function verifyWebhook({
  rawBody,
  parsedBody,
  signatureHeader,
  secret,
  toleranceSeconds = 300,
  nowMs = Date.now(),
}) {
  if (!signatureHeader || !secret) {
    return { ok: false, error: 'ERR_WEBHOOK_MISSING_HEADER' };
  }
  if (rawBody === undefined || rawBody === null) {
    return { ok: false, error: 'ERR_WEBHOOK_MISSING_RAW_BODY' };
  }

  let ts = 0;
  const candidateSigs = [];
  for (const token of signatureHeader.split(',')) {
    const [rawKey, ...rest] = token.trim().split('=');
    const val = rest.join('=').trim();
    if (rawKey === 't') ts = Number(val);
    if (rawKey === 'v1' && val) candidateSigs.push(val.toLowerCase());
  }

  if (!ts || candidateSigs.length === 0) {
    return { ok: false, error: 'ERR_WEBHOOK_MALFORMED_HEADER' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - ts) > toleranceSeconds) {
    return { ok: false, error: 'ERR_WEBHOOK_TIMESTAMP_EXPIRED' };
  }

  const rawBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(String(rawBody), 'utf8');
  const signedPayload = Buffer.concat([
    Buffer.from(\`\${ts}.\`, 'utf8'),
    rawBuffer,
  ]);
  const expected = crypto
    .createHmac('sha256', secret)
    .update(signedPayload)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'hex');
  const matched = candidateSigs.some((sig) => {
    if (!/^[0-9a-f]+$/.test(sig)) return false;
    const sigBuf = Buffer.from(sig, 'hex');
    return expectedBuf.length === sigBuf.length && crypto.timingSafeEqual(expectedBuf, sigBuf);
  });

  if (!matched) {
    return { ok: false, error: 'ERR_WEBHOOK_INVALID_SIGNATURE' };
  }

  return { ok: true, timestamp: ts, rotationCandidates: candidateSigs.length };
}
`,
};
