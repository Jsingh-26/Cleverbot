// Call mode: tickets gate search, config reports the engine, Nuance stays off without a key.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.CALL_TICKET_SECRET = 'test-secret-for-tickets-only';
const { issueTicket, ticketValid, sameText } = await import('../server/call/guard.mjs');
const config = (await import('../server/call/config.mjs')).default;
const search = (await import('../server/call/search.mjs')).default;
const nuance = (await import('../server/call/nuance-token.mjs')).default;

const post = (body) => new Request('https://x.test/api', { method: 'POST', body: JSON.stringify(body) });

test('a fresh ticket is valid; a forged or tampered one is not', () => {
  const t = issueTicket();
  assert.equal(ticketValid(t), true);
  assert.equal(ticketValid(t.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))), false);
  assert.equal(ticketValid(`${Date.now() + 1e6}.forged`), false);
  assert.equal(ticketValid(''), false);
});

test('an expired ticket is refused', () => {
  const real = Date.now;
  const t = issueTicket();
  Date.now = () => real() + 36 * 60e3;
  try { assert.equal(ticketValid(t), false); } finally { Date.now = real; }
});

test('sameText needs equal, non-empty text', () => {
  assert.equal(sameText('abc', 'abc'), true);
  assert.equal(sameText('abc', 'abd'), false);
  assert.equal(sameText('', ''), false);
});

test('search without a ticket is refused', async () => {
  const r = await search(post({ query: 'cricket' }));
  assert.equal(r.status, 401);
});

test('config picks gemini by default and nuance when asked and keyed', async () => {
  process.env.GEMINI_API_KEY = 'x';
  delete process.env.NUANCE_API_KEY;
  process.env.ENGINE = 'nuance';
  let c = await (await config(new Request('https://x.test/api/call/config'))).json();
  assert.equal(c.engine, 'gemini');
  process.env.NUANCE_API_KEY = 'y';
  c = await (await config(new Request('https://x.test/api/call/config'))).json();
  assert.equal(c.engine, 'nuance');
  delete process.env.ENGINE; delete process.env.NUANCE_API_KEY; delete process.env.GEMINI_API_KEY;
  c = await (await config(new Request('https://x.test/api/call/config'))).json();
  assert.equal(c.engine, null);
});

test('nuance token answers 503 until NUANCE_API_KEY is set', async () => {
  const r = await nuance(post({}));
  assert.equal(r.status, 503);
});

test('CALL_LIMITS=off admits everyone uncapped without counting', async () => {
  const { admitCall } = await import('../server/call/guard.mjs');
  process.env.CALL_LIMITS = 'off';
  try {
    const admit = await admitCall(new Request('https://x/api/call/token', { method: 'POST' }), { resuming: true });
    assert.deepEqual(admit, { ok: true, uncapped: true, seconds: null });
  } finally {
    delete process.env.CALL_LIMITS;
  }
});

test('CALL_LIMITS unset defaults to capped guest calls (resuming refused)', async () => {
  const { admitCall } = await import('../server/call/guard.mjs');
  delete process.env.CALL_LIMITS;
  const admit = await admitCall(new Request('https://x/api/call/token', { method: 'POST' }), { resuming: true });
  assert.equal(admit.ok, false);
  assert.equal(admit.status, 403);
});

test('/api/call/token rate-limits rapid bursts with 429 and Retry-After', async () => {
  const { resetRateLimits } = await import('../server/lib/rate-limit.mjs');
  const geminiToken = (await import('../server/call/gemini-token.mjs')).default;
  resetRateLimits();
  delete process.env.GEMINI_API_KEY;
  process.env.ACCESS_CODE = 'owner-call-code';

  const makeReq = (headers = {}) =>
    new Request('https://x.test/api/call/token', {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.7', ...headers },
      body: '{}',
    });

  for (let i = 0; i < 6; i++) {
    const r = await geminiToken(makeReq());
    assert.equal(r.status, 503); // passes rate limit, hits missing GEMINI_API_KEY
  }

  const throttled = await geminiToken(makeReq());
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('Retry-After')) >= 1);

  const owner = await geminiToken(makeReq({ 'x-access-code': 'owner-call-code' }));
  assert.equal(owner.status, 503); // bypassed rate limit
  delete process.env.ACCESS_CODE;
  resetRateLimits();
});

test('config reports uncapped true only when owner ACCESS_CODE header matches', async () => {
  process.env.GEMINI_API_KEY = 'x';
  process.env.ACCESS_CODE = 'demo-owner-secret';
  try {
    const guest = await (await config(new Request('https://x.test/api/call/config'))).json();
    assert.equal(guest.uncapped, false);
    assert.equal(guest.guestSeconds, 180);

    const owner = await (await config(new Request('https://x.test/api/call/config', {
      headers: { 'x-access-code': 'demo-owner-secret' },
    }))).json();
    assert.equal(owner.uncapped, true);
  } finally {
    delete process.env.ACCESS_CODE;
    delete process.env.GEMINI_API_KEY;
  }
});
