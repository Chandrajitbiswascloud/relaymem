import crypto from 'node:crypto';

// WORKING FIX #3 (v1): Hash exact rawBody bytes + strict abs clock skew + timingSafeEqual.
// Note: assumes a single `v1=` signature. Dual-secret rotation later breaks this assumption!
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
    Buffer.from(`${ts}.`, 'utf8'),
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
