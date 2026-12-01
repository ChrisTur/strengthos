// Unit tests for netlify/functions/_oauth.js — run with `npm run test:unit`
// (Node's built-in test runner; Playwright ignores tests/unit/).
//
// Real RS256 signatures against a locally generated key served as a fake
// JWKS, so verification runs the same code path as production; only the
// network fetch and the database are stand-ins.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'unit-test-secret';
process.env.GOOGLE_CLIENT_ID = 'web-client.apps.googleusercontent.com';
process.env.APPLE_SERVICES_ID = 'com.strengthos.web';
const oauth = require('../../netlify/functions/_oauth');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const { privateKey: otherKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };

let jwksFetches = 0;
beforeEach(() => {
  oauth._jwks.clear();
  jwksFetches = 0;
  global.fetch = async () => { jwksFetches++; return { ok: true, json: async () => ({ keys: [JWK] }) }; };
});

const now = () => Math.floor(Date.now() / 1000);
function googleToken(claims = {}, { key = privateKey, kid = 'k1' } = {}) {
  return jwt.sign({
    iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, sub: 'g-123',
    email: 'Chris@Example.com', email_verified: true, name: 'Chris Turner',
    iat: now(), exp: now() + 3600, ...claims,
  }, key, { algorithm: 'RS256', keyid: kid });
}
function appleToken(claims = {}) {
  return jwt.sign({
    iss: 'https://appleid.apple.com', aud: process.env.APPLE_SERVICES_ID, sub: 'a-456',
    email: 'abc@privaterelay.appleid.com', email_verified: 'true',
    iat: now(), exp: now() + 600, ...claims,
  }, privateKey, { algorithm: 'RS256', keyid: 'k1' });
}
const rejects = (p, status) => assert.rejects(p, e => e.status === status);

// ── verifyIdToken ─────────────────────────────────────────────────────────────
test('accepts a valid Google token and normalises the identity', async () => {
  const id = await oauth.verifyIdToken('google', googleToken());
  assert.deepEqual(id, { provider: 'google', subject: 'g-123', email: 'chris@example.com', emailVerified: true, name: 'Chris Turner' });
});

test('accepts a valid Apple token (email_verified is the string "true")', async () => {
  const id = await oauth.verifyIdToken('apple', appleToken());
  assert.equal(id.subject, 'a-456');
  assert.equal(id.emailVerified, true);
  assert.equal(id.name, null);
});

test('rejects a token issued for a different app (aud)', () =>
  rejects(oauth.verifyIdToken('google', googleToken({ aud: 'someone-elses-app' })), 401));

test('rejects a token from the wrong issuer', () =>
  rejects(oauth.verifyIdToken('google', googleToken({ iss: 'https://evil.example' })), 401));

test('rejects an expired token', () =>
  rejects(oauth.verifyIdToken('google', googleToken({ iat: now() - 7200, exp: now() - 3600 })), 401));

test('rejects a token signed with a key that is not in the JWKS', () =>
  rejects(oauth.verifyIdToken('google', googleToken({}, { key: otherKey })), 401));

test('rejects an unsigned (alg "none") token without fetching keys', async () => {
  const forged = jwt.sign({ sub: 'x', aud: process.env.GOOGLE_CLIENT_ID, iss: 'https://accounts.google.com' }, null, { algorithm: 'none' });
  await rejects(oauth.verifyIdToken('google', forged), 401);
  assert.equal(jwksFetches, 0);
});

test('a Google token cannot be used as an Apple token', () =>
  rejects(oauth.verifyIdToken('apple', googleToken()), 401));

test('unknown kid triggers at most one refetch, and keys are cached between calls', async () => {
  await oauth.verifyIdToken('google', googleToken());
  await oauth.verifyIdToken('google', googleToken());
  assert.equal(jwksFetches, 1);
  await rejects(oauth.verifyIdToken('google', googleToken({}, { kid: 'rotated' })), 401);
  assert.equal(jwksFetches, 1); // within the refetch cooldown — no hammering the provider
});

test('a provider without credentials configured is refused (503)', async () => {
  const saved = process.env.APPLE_SERVICES_ID;
  delete process.env.APPLE_SERVICES_ID;
  try { await rejects(oauth.verifyIdToken('apple', appleToken()), 503); }
  finally { process.env.APPLE_SERVICES_ID = saved; }
});

test('unknown provider is a 400', () => rejects(oauth.verifyIdToken('facebook', googleToken()), 400));

// ── findOrCreateUser / linkIdentity against an in-memory stand-in for Postgres ──
function fakePool() {
  const db = { users: [], identities: [], settings: [] };
  let n = 0;
  const query = async (sql, p = []) => {
    sql = sql.replace(/\s+/g, ' ').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [] };
    if (sql.includes('FROM user_identities i JOIN users u')) {
      const i = db.identities.find(x => x.provider === p[0] && x.subject === p[1]);
      const u = i && db.users.find(x => x.id === i.user_id);
      return { rows: u ? [{ id: u.id, name: u.name, email: u.email }] : [] };
    }
    if (sql.startsWith('SELECT id, name, email FROM users WHERE email=')) {
      return { rows: db.users.filter(u => u.email === p[0]).map(({ id, name, email }) => ({ id, name, email })) };
    }
    if (sql.startsWith('INSERT INTO users')) {
      if (db.users.some(u => u.email === p[0])) throw Object.assign(new Error('dup'), { code: '23505' });
      const u = { id: 'u' + (++n), email: p[0], name: p[1], password_hash: null };
      db.users.push(u);
      return { rows: [{ id: u.id, name: u.name, email: u.email }] };
    }
    if (sql.startsWith('INSERT INTO user_settings')) { db.settings.push(p[0]); return { rows: [] }; }
    if (sql.startsWith('INSERT INTO user_identities')) {
      const exists = db.identities.some(x => x.provider === p[0] && x.subject === p[1]);
      if (exists && sql.includes('ON CONFLICT')) return { rows: [] };
      if (exists) throw Object.assign(new Error('dup'), { code: '23505' });
      db.identities.push({ provider: p[0], subject: p[1], user_id: p[2], email: p[3] });
      return { rows: [] };
    }
    throw new Error('fakePool: unhandled SQL: ' + sql);
  };
  return { db, query, connect: async () => ({ query, release() {} }) };
}
const google = (o = {}) => ({ provider: 'google', subject: 'g-1', email: 'chris@example.com', emailVerified: true, name: 'Chris T', ...o });

test('first sign-in creates a user, their settings row and the identity', async () => {
  const pool = fakePool();
  const r = await oauth.findOrCreateUser(pool, google());
  assert.equal(r.isNew, true);
  assert.equal(r.user.name, 'Chris T');
  assert.equal(pool.db.settings.length, 1);
  assert.equal(pool.db.identities[0].user_id, r.user.id);
});

test('signing in again returns the same user', async () => {
  const pool = fakePool();
  const a = await oauth.findOrCreateUser(pool, google());
  const b = await oauth.findOrCreateUser(pool, google({ email: 'changed@example.com' }));
  assert.equal(b.user.id, a.user.id);
  assert.equal(b.isNew, false);
  assert.equal(pool.db.users.length, 1);
});

test('an existing password account is linked by verified email, not duplicated', async () => {
  const pool = fakePool();
  pool.db.users.push({ id: 'old', email: 'chris@example.com', name: 'Chris', password_hash: 'x' });
  const r = await oauth.findOrCreateUser(pool, google());
  assert.deepEqual([r.user.id, r.isNew, r.linked], ['old', false, true]);
  assert.equal(pool.db.users.length, 1);
});

test('an UNverified email never takes over the account that owns that address', async () => {
  const pool = fakePool();
  pool.db.users.push({ id: 'old', email: 'chris@example.com', name: 'Chris', password_hash: 'x' });
  await assert.rejects(oauth.findOrCreateUser(pool, google({ emailVerified: false })), e => e.status === 409);
  assert.equal(pool.db.identities.length, 0);
});

test('Apple name from the browser is used for a new account; falls back to the email', async () => {
  const pool = fakePool();
  const a = await oauth.findOrCreateUser(pool, { provider: 'apple', subject: 'a-1', email: 'x@privaterelay.appleid.com', emailVerified: true, name: null }, { name: 'Ann Lee' });
  assert.equal(a.user.name, 'Ann Lee');
  const b = await oauth.findOrCreateUser(pool, { provider: 'apple', subject: 'a-2', email: 'bob@example.com', emailVerified: true, name: null });
  assert.equal(b.user.name, 'bob');
});

test('linking refuses an identity that already belongs to someone else', async () => {
  const pool = fakePool();
  const a = await oauth.findOrCreateUser(pool, google());
  await assert.rejects(oauth.linkIdentity(pool, 'someone-else', google()), e => e.status === 409);
  await oauth.linkIdentity(pool, a.user.id, google()); // re-linking your own is a no-op
  assert.equal(pool.db.identities.length, 1);
});
