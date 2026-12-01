import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import app from '../src/app.js';
import { setTestAuthHandlers, setTestDbHandler, forwardingClientOptions, isClientIpForwardingEnabled } from '../src/config/supabase.js';
import { resolveTrustProxy, rateLimitConfig } from '../src/config/rateLimits.js';

// Real HTTP server so response lifecycle events (used by the limiter to un-count successes) fire
// exactly as in production. Each simulated client is identified via X-Forwarded-For from a trusted
// loopback proxy, mirroring Render's proxy in front of the app.
let baseUrl = '';
let server;

async function request(_app, options = {}, clientIp = '127.0.0.1') {
  const headers = { ...(options.headers || {}) };
  if (clientIp && !Object.keys(headers).some((h) => h.toLowerCase() === 'x-forwarded-for')) {
    headers['x-forwarded-for'] = clientIp;
  }
  let body;
  if (options.body) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await fetch(baseUrl + options.url, { method: options.method || 'GET', headers, body });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { statusCode: res.status, headers: Object.fromEntries(res.headers.entries()), body: text, json };
}

const PASSWORD = 'correct-horse-battery';
let supabaseSignIns = 0;
let providerMode = 'normal'; // 'normal' | 'throttled'
let ipCounter = 1;
const uniqueIp = () => `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
let emailCounter = 1;
const uniqueEmail = () => `student${emailCounter++}@student.ruet.ac.bd`;

const login = (email, password, ip, headers = {}) =>
  request(app, { method: 'POST', url: '/api/auth/login', body: { email, password }, headers }, ip);

describe('Login rate limiting and client IP handling', () => {
  let previousTrust;
  before(async () => {
    previousTrust = app.get('trust proxy');
    app.set('trust proxy', 'loopback');
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    setTestAuthHandlers({
      signInWithPassword: async ({ email, password }) => {
        supabaseSignIns += 1;
        await new Promise((r) => setTimeout(r, 5)); // simulate network latency for overlap
        if (providerMode === 'throttled') {
          return { data: { user: null, session: null }, error: { status: 429, code: 'over_request_rate_limit', message: 'Request rate limit reached' } };
        }
        if (password !== PASSWORD) {
          return { data: { user: null, session: null }, error: { status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' } };
        }
        return { data: { user: { id: 'u-' + email, email }, session: { access_token: 'at', refresh_token: 'rt' } }, error: null };
      }
    });
    setTestDbHandler(() => {
      const builder = new Proxy({}, {
        get(_, prop) {
          if (prop === 'then') return (resolve) => resolve({ data: [], error: null });
          return () => builder;
        }
      });
      return builder;
    });
  });

  beforeEach(() => {
    supabaseSignIns = 0;
    providerMode = 'normal';
  });

  after(async () => {
    setTestAuthHandlers(null);
    setTestDbHandler(null);
    app.set('trust proxy', previousTrust);
    await new Promise((resolve) => server.close(resolve));
  });

  test('successful login returns 200 and repeated successes are never counted as failures', async () => {
    const ip = uniqueIp();
    const email = uniqueEmail();
    const limit = rateLimitConfig.login.failuresPerAccountPerIp;
    for (let i = 0; i < limit * 4; i += 1) {
      const res = await login(email, PASSWORD, ip);
      assert.equal(res.statusCode, 200, `success #${i + 1} must not be rate limited`);
    }
  });

  test('wrong password returns 401 with a clear message', async () => {
    const res = await login(uniqueEmail(), 'wrong', uniqueIp());
    assert.equal(res.statusCode, 401);
    assert.equal(res.json.code, 'INVALID_CREDENTIALS');
    assert.equal(res.json.error, 'Invalid email or password.');
  });

  test('brute force: after 5 failures the account+IP pair gets 429 with Retry-After and retryAfter', async () => {
    const ip = uniqueIp();
    const email = uniqueEmail();
    const limit = rateLimitConfig.login.failuresPerAccountPerIp;
    for (let i = 0; i < limit; i += 1) {
      assert.equal((await login(email, 'wrong', ip)).statusCode, 401);
    }
    const blocked = await login(email, 'wrong', ip);
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.json.code, 'LOGIN_RATE_LIMITED');
    const retryHeader = Number(blocked.headers['retry-after']);
    assert.ok(retryHeader > 0 && retryHeader <= rateLimitConfig.login.windowMinutes * 60, `Retry-After=${retryHeader}`);
    assert.equal(blocked.json.retryAfter, retryHeader);
    assert.ok(String(blocked.headers.ratelimit || '').includes('login-account-ip'));
    // The correct password is also refused while locked, so guessing cannot continue.
    assert.equal((await login(email, PASSWORD, ip)).statusCode, 429);
    assert.equal(supabaseSignIns, limit, 'blocked attempts never reach Supabase');
  });

  test('a lockout on one account does not block other students on the same campus IP', async () => {
    const campusIp = uniqueIp();
    const victim = uniqueEmail();
    for (let i = 0; i <= rateLimitConfig.login.failuresPerAccountPerIp; i += 1) await login(victim, 'wrong', campusIp);
    assert.equal((await login(victim, PASSWORD, campusIp)).statusCode, 429);
    for (let i = 0; i < 25; i += 1) {
      const res = await login(uniqueEmail(), PASSWORD, campusIp);
      assert.equal(res.statusCode, 200, 'other users on the shared IP still sign in');
    }
  });

  test('concurrent burst: 20 simultaneous wrong attempts let exactly 5 through', async () => {
    const ip = uniqueIp();
    const email = uniqueEmail();
    const results = await Promise.all(Array.from({ length: 20 }, () => login(email, 'wrong', ip)));
    const codes = results.map((r) => r.statusCode);
    const limit = rateLimitConfig.login.failuresPerAccountPerIp;
    assert.equal(codes.filter((c) => c === 401).length, limit);
    assert.equal(codes.filter((c) => c === 429).length, 20 - limit);
    assert.equal(supabaseSignIns, limit);
  });

  test('concurrent successful logins from one IP are all accepted', async () => {
    const ip = uniqueIp();
    const results = await Promise.all(Array.from({ length: 40 }, () => login(uniqueEmail(), PASSWORD, ip)));
    assert.ok(results.every((r) => r.statusCode === 200));
  });

  test('distributed guessing against one account is capped across IPs', async () => {
    const email = uniqueEmail();
    const limit = rateLimitConfig.login.failuresPerAccount;
    for (let i = 0; i < limit; i += 1) {
      assert.equal((await login(email, 'wrong', uniqueIp())).statusCode, 401);
    }
    const blocked = await login(email, 'wrong', uniqueIp());
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.json.code, 'LOGIN_RATE_LIMITED_ACCOUNT');
  });

  test('credential stuffing from one IP is capped, but successes from that IP are unaffected until then', async () => {
    const ip = uniqueIp();
    const limit = rateLimitConfig.login.failuresPerIp;
    for (let i = 0; i < limit; i += 1) {
      assert.equal((await login(uniqueEmail(), 'wrong', ip)).statusCode, 401);
    }
    const blocked = await login(uniqueEmail(), 'wrong', ip);
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.json.code, 'LOGIN_RATE_LIMITED_IP');
    assert.equal((await login(uniqueEmail(), PASSWORD, uniqueIp())).statusCode, 200, 'other networks unaffected');
  });

  test('Supabase throttling becomes a clean 429 with Retry-After and does not use up attempts', async () => {
    const ip = uniqueIp();
    const email = uniqueEmail();
    providerMode = 'throttled';
    for (let i = 0; i < 10; i += 1) {
      const res = await login(email, PASSWORD, ip);
      assert.equal(res.statusCode, 429);
      assert.equal(res.json.code, 'AUTH_PROVIDER_RATE_LIMITED');
      assert.equal(res.headers['retry-after'], '60');
      assert.equal(res.json.retryAfter, 60);
    }
    providerMode = 'normal';
    assert.equal((await login(email, PASSWORD, ip)).statusCode, 200, 'provider throttling did not lock the user out');
  });

  test('login traffic is not counted by the general API limiter (no overlapping limits)', async () => {
    const ip = uniqueIp();
    const anonLimit = rateLimitConfig.api.perAnonymousIp;
    for (let i = 0; i < anonLimit; i += 1) {
      await request(app, { url: '/api/directory' }, ip);
    }
    const exhausted = await request(app, { url: '/api/directory' }, ip);
    assert.equal(exhausted.statusCode, 429);
    assert.equal(exhausted.json.code, 'API_RATE_LIMITED');
    assert.equal((await login(uniqueEmail(), PASSWORD, ip)).statusCode, 200, 'login still works');
    const signedIn = await request(app, { url: '/api/directory', headers: { authorization: 'Bearer session-token-a' } }, ip);
    assert.equal(signedIn.statusCode, 200, 'signed-in users on the same network have their own bucket');
  });

  test('client IP comes from the trusted proxy hop; a spoofed X-Forwarded-For cannot escape a lockout', async () => {
    const previous = app.get('trust proxy');
    app.set('trust proxy', 1); // exactly one trusted hop, as on Render
    try {
      const email = uniqueEmail();
      const realClient = '203.0.113.77';
      const via = (spoof) => ({ 'x-forwarded-for': `${spoof}, ${realClient}` });
      for (let i = 0; i < rateLimitConfig.login.failuresPerAccountPerIp; i += 1) {
        await login(email, 'wrong', null, via(`6.6.6.${i}`));
      }
      const res = await login(email, 'wrong', null, via('9.9.9.9'));
      assert.equal(res.statusCode, 429, 'changing the client-supplied part of X-Forwarded-For does not reset the limit');
      // A different real client behind the same proxy is a different user.
      const other = await login(email, PASSWORD, null, { 'x-forwarded-for': '203.0.113.78' });
      assert.equal(other.statusCode, 200);
    } finally {
      app.set('trust proxy', previous);
    }
  });

  test('CORS exposes Retry-After and RateLimit headers to the browser', async () => {
    const res = await login(uniqueEmail(), PASSWORD, uniqueIp(), { origin: 'https://ruethealthcenter.netlify.app' });
    const exposed = String(res.headers['access-control-expose-headers'] || '');
    assert.match(exposed, /Retry-After/);
    assert.match(exposed, /RateLimit/);
  });
});

describe('Proxy trust and Supabase IP forwarding configuration', () => {
  test('resolveTrustProxy defaults and rejects the spoofable "true"', () => {
    assert.deepEqual(resolveTrustProxy(undefined, 'production'), { value: 1 });
    assert.deepEqual(resolveTrustProxy(undefined, 'development'), { value: false });
    assert.deepEqual(resolveTrustProxy('2', 'production'), { value: 2 });
    assert.deepEqual(resolveTrustProxy('false', 'production'), { value: false });
    assert.deepEqual(resolveTrustProxy('loopback, 10.0.0.0/8', 'production'), { value: ['loopback', '10.0.0.0/8'] });
    const t = resolveTrustProxy('true', 'production');
    assert.equal(t.value, 1);
    assert.ok(t.warning);
  });

  test('Sb-Forwarded-For forwarding is opt-in and sets the header on a session-less client', () => {
    assert.equal(isClientIpForwardingEnabled(), false);
    const opts = forwardingClientOptions('203.0.113.5');
    assert.equal(opts.global.headers['Sb-Forwarded-For'], '203.0.113.5');
    assert.equal(opts.auth.persistSession, false);
  });
});
