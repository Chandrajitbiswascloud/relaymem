import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyWebhook } from './webhook.js';

const TEST_SECRET = 'demo-primary-signing-secret-for-unit-tests';
const NOW_MS = 1766160000000; // Fixed deterministic clock
const NOW_SEC = Math.floor(NOW_MS / 1000);

function sign(rawBody, ts = NOW_SEC, secret = TEST_SECRET) {
  return crypto
    .createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), Buffer.from(rawBody, 'utf8')]))
    .digest('hex');
}

test('accepts webhook with pretty-printed whitespace and unsorted keys', () => {
  const rawBody = '{\n  "txn_id": "UPI-9042",\n  "amount": 49900,\n  "currency": "INR"\n}';
  const parsedBody = JSON.parse(rawBody);
  const sig = sign(rawBody);

  const res = verifyWebhook({
    rawBody,
    parsedBody,
    signatureHeader: `t=${NOW_SEC},v1=${sig}`,
    secret: TEST_SECRET,
    nowMs: NOW_MS,
  });

  assert.equal(res.ok, true);
});

test('accepts uppercase hex signature over exact rawBody', () => {
  const rawBody = '{"event":"payment.captured","handle":"demo-upi-handle"}';
  const sig = sign(rawBody).toUpperCase();

  const res = verifyWebhook({
    rawBody,
    parsedBody: JSON.parse(rawBody),
    signatureHeader: `t=${NOW_SEC},v1=${sig}`,
    secret: TEST_SECRET,
    nowMs: NOW_MS,
  });

  assert.equal(res.ok, true);
});

test('rejects replayed webhook older than 5 minutes', () => {
  const rawBody = '{"event":"payment.failed","id":"pay_123"}';
  const oldTs = NOW_SEC - 301;
  const sig = sign(rawBody, oldTs);

  const res = verifyWebhook({
    rawBody,
    parsedBody: JSON.parse(rawBody),
    signatureHeader: `t=${oldTs},v1=${sig}`,
    secret: TEST_SECRET,
    nowMs: NOW_MS,
  });

  assert.equal(res.ok, false);
  assert.equal(res.error, 'ERR_WEBHOOK_TIMESTAMP_EXPIRED');
});

test('rejects future-dated webhook beyond clock skew tolerance', () => {
  const rawBody = '{"event":"payment.captured","id":"pay_future"}';
  const futureTs = NOW_SEC + 301;
  const sig = sign(rawBody, futureTs);

  const res = verifyWebhook({
    rawBody,
    parsedBody: JSON.parse(rawBody),
    signatureHeader: `t=${futureTs},v1=${sig}`,
    secret: TEST_SECRET,
    nowMs: NOW_MS,
  });

  assert.equal(res.ok, false);
  assert.equal(res.error, 'ERR_WEBHOOK_TIMESTAMP_EXPIRED');
});

if (process.env.WEBHOOK_ROTATION_TEST === '1') {
  test('supports dual-secret rotation header with multiple v1 signatures', () => {
    const rawBody = '{"event":"settlement.completed","batch":"KOL-42"}';
    const rotatedOutSig = sign(rawBody, NOW_SEC, 'demo-rotated-signing-secret');
    const activeSig = sign(rawBody, NOW_SEC, TEST_SECRET);

    const res = verifyWebhook({
      rawBody,
      parsedBody: JSON.parse(rawBody),
      signatureHeader: `t=${NOW_SEC},v1=${activeSig},v1=${rotatedOutSig}`,
      secret: TEST_SECRET,
      nowMs: NOW_MS,
    });

    assert.equal(res.ok, true);
  });
}
