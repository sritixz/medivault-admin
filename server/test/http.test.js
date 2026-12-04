// HTTP smoke tests for routes that answer before touching MongoDB (no database needed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

let server;
let base;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((r) => server.close(r)));

test('GET /api/health', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'ok');
});

test('GET /api/app/meta returns app bootstrap data', async () => {
  const res = await fetch(`${base}/api/app/meta`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.recordCategories.includes('All records'));
  assert.ok(Array.isArray(body.medicineFrequencies));
  assert.ok(body.relations.includes('Self'));
});

test('signed-in routes reject requests without a token', async () => {
  for (const path of ['/api/app/me', '/api/app/records', '/api/app/medicines/today', '/api/app/family']) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 401, path);
  }
});

test('signed-in routes reject a forged token', async () => {
  const res = await fetch(`${base}/api/app/home`, { headers: { Authorization: 'Bearer not.a.jwt' } });
  assert.equal(res.status, 401);
});

test('OTP request validates the contact before any lookup', async () => {
  const res = await fetch(`${base}/api/app/auth/otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '12' }),
  });
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error);
});

test('malformed JSON gives a 400 JSON error', async () => {
  const res = await fetch(`${base}/api/app/auth/otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad',
  });
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error);
});

test('Razorpay webhook rejects an unsigned call', async () => {
  const res = await fetch(`${base}/api/app/payments/razorpay/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.ok([400, 401, 404].includes(res.status), `got ${res.status}`);
});
