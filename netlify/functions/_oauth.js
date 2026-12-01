// Sign in with Google / Sign in with Apple — server side.
//
// The browser gets an ID token (a JWT) straight from Google or Apple and
// posts it here. Nothing in that token can be trusted until we've checked:
//   - it's signed by the provider (key looked up by `kid` in their JWKS),
//   - it was issued *for this app* (aud = our client ID), by them (iss),
//   - it hasn't expired.
// Only then do we read who it says the user is (`sub`, the provider's stable
// per-user ID) and their email.
//
// Uses Node's built-in crypto to turn a JWK into a public key plus the
// already-installed jsonwebtoken to verify — no extra dependency.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const PROVIDERS = {
  google: {
    jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
    audiences: () => _list(process.env.GOOGLE_CLIENT_ID),
  },
  apple: {
    jwksUrl: 'https://appleid.apple.com/auth/keys',
    issuers: ['https://appleid.apple.com'],
    audiences: () => _list(process.env.APPLE_SERVICES_ID),
  },
};

// Comma-separated so the native app's client IDs (iOS bundle ID, Android
// client) can be accepted alongside the web one later without a code change.
function _list(v) { return String(v || '').split(',').map(s => s.trim()).filter(Boolean); }

function providerConfigured(provider) {
  return !!PROVIDERS[provider] && PROVIDERS[provider].audiences().length > 0;
}

// ── JWKS cache ────────────────────────────────────────────────────────────────
// Providers rotate keys every few days/weeks. Keep keys for an hour per warm
// function instance; an unknown `kid` forces one refetch (a rotation that
// happened since we cached), rate-limited so junk tokens can't make every
// request hit Google/Apple.
const JWKS_TTL_MS = 60 * 60 * 1000;
const JWKS_MIN_REFETCH_MS = 30 * 1000;
const _jwks = new Map(); // provider -> { keys, fetchedAt }

async function _fetchJwks(provider) {
  const res = await fetch(PROVIDERS[provider].jwksUrl);
  if (!res.ok) throw Object.assign(new Error('Could not reach the sign-in provider'), { status: 502 });
  const { keys } = await res.json();
  const entry = { keys: Array.isArray(keys) ? keys : [], fetchedAt: Date.now() };
  _jwks.set(provider, entry);
  return entry;
}

async function _getKey(provider, kid) {
  let entry = _jwks.get(provider);
  if (!entry || Date.now() - entry.fetchedAt > JWKS_TTL_MS) entry = await _fetchJwks(provider);
  let jwk = entry.keys.find(k => k.kid === kid);
  if (!jwk && Date.now() - entry.fetchedAt > JWKS_MIN_REFETCH_MS) {
    entry = await _fetchJwks(provider);
    jwk = entry.keys.find(k => k.kid === kid);
  }
  if (!jwk) return null;
  return crypto.createPublicKey({ key: jwk, format: 'jwk' }).export({ type: 'spki', format: 'pem' });
}

const _bad = msg => Object.assign(new Error(msg), { status: 401 });

// Returns { provider, subject, email, emailVerified, name } or throws (status 401/502).
async function verifyIdToken(provider, idToken) {
  const cfg = PROVIDERS[provider];
  if (!cfg) throw Object.assign(new Error('Unknown sign-in provider'), { status: 400 });
  const audiences = cfg.audiences();
  if (!audiences.length) throw Object.assign(new Error(`Sign in with ${provider} is not configured`), { status: 503 });
  if (typeof idToken !== 'string' || idToken.length > 8192) throw _bad('Invalid sign-in token');

  const decoded = jwt.decode(idToken, { complete: true });
  if (!decoded || !decoded.header || decoded.header.alg !== 'RS256' || !decoded.header.kid) {
    throw _bad('Invalid sign-in token');
  }
  const pem = await _getKey(provider, decoded.header.kid);
  if (!pem) throw _bad('Invalid sign-in token');

  let p;
  try {
    p = jwt.verify(idToken, pem, {
      algorithms: ['RS256'], audience: audiences, issuer: cfg.issuers, clockTolerance: 60,
    });
  } catch {
    throw _bad('Sign-in token is invalid or expired — please try again');
  }
  if (!p.sub) throw _bad('Invalid sign-in token');

  // Apple sends email_verified as the string "true"; Google as a boolean.
  const emailVerified = p.email_verified === true || p.email_verified === 'true';
  return {
    provider,
    subject: String(p.sub),
    email: p.email ? String(p.email).toLowerCase().trim() : null,
    emailVerified,
    name: typeof p.name === 'string' ? p.name.trim() : null, // Google only; Apple sends the name to the browser, once
  };
}

// ── Accounts ──────────────────────────────────────────────────────────────────
// Find-or-create the user an identity belongs to:
//   1. this Google/Apple account has signed in before        → that user
//   2. its *verified* email matches an existing account      → link it to that
//      user (this is how existing password accounts move over to Google/Apple)
//   3. otherwise                                             → a new user
// Returns { user: {id,name,email}, isNew, linked }.
async function findOrCreateUser(pool, identity, { name } = {}) {
  const existing = await _userForIdentity(pool, identity);
  if (existing) return { user: existing, isNew: false, linked: false };

  if (!identity.email) {
    throw Object.assign(new Error('Your account didn’t share an email address, which strengthOS needs to sign you in.'), { status: 400 });
  }

  const { rows: byEmail } = await pool.query('SELECT id, name, email FROM users WHERE email=$1', [identity.email]);
  if (byEmail.length) {
    // An unverified email could belong to anyone — never attach it to the
    // account that owns that address.
    if (!identity.emailVerified) {
      throw Object.assign(new Error('An account with this email already exists. Sign in with your password, then link this account from your profile menu.'), { status: 409 });
    }
    await _insertIdentity(pool, identity, byEmail[0].id);
    // Re-read: if a parallel first sign-in already linked this identity, follow it.
    const user = (await _userForIdentity(pool, identity)) || byEmail[0];
    return { user, isNew: false, linked: true };
  }

  const displayName = _cleanName(name) || _cleanName(identity.name) || _cleanName(identity.email.split('@')[0]) || 'Athlete';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [user] } = await client.query(
      'INSERT INTO users (email, name, password_hash) VALUES ($1,$2,NULL) RETURNING id, name, email',
      [identity.email, displayName]
    );
    await client.query('INSERT INTO user_settings (user_id) VALUES ($1)', [user.id]);
    await client.query(
      'INSERT INTO user_identities (provider, subject, user_id, email) VALUES ($1,$2,$3,$4)',
      [identity.provider, identity.subject, user.id, identity.email]
    );
    await client.query('COMMIT');
    return { user, isNew: true, linked: false };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    // Lost a race with a parallel first sign-in for the same person: use theirs.
    if (e.code === '23505') {
      const user = await _userForIdentity(pool, identity);
      if (user) return { user, isNew: false, linked: false };
    }
    throw e;
  } finally {
    client.release();
  }
}

// Attach a Google/Apple account to an already signed-in user (Profile → Linked accounts).
async function linkIdentity(pool, userId, identity) {
  const owner = await _userForIdentity(pool, identity);
  if (owner && owner.id !== userId) {
    throw Object.assign(new Error('That account is already linked to a different strengthOS user.'), { status: 409 });
  }
  if (!owner) await _insertIdentity(pool, identity, userId);
}

async function listIdentities(pool, userId) {
  const [{ rows }, { rows: [u] }] = await Promise.all([
    pool.query('SELECT provider, email, created_at AS "linkedAt" FROM user_identities WHERE user_id=$1 ORDER BY created_at', [userId]),
    pool.query('SELECT password_hash IS NOT NULL AS "hasPassword" FROM users WHERE id=$1', [userId]),
  ]);
  return { identities: rows, hasPassword: !!(u && u.hasPassword) };
}

async function _userForIdentity(pool, identity) {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email FROM user_identities i JOIN users u ON u.id = i.user_id
      WHERE i.provider=$1 AND i.subject=$2`,
    [identity.provider, identity.subject]
  );
  return rows[0] || null;
}

function _insertIdentity(pool, identity, userId) {
  return pool.query(
    `INSERT INTO user_identities (provider, subject, user_id, email) VALUES ($1,$2,$3,$4)
     ON CONFLICT (provider, subject) DO NOTHING`,
    [identity.provider, identity.subject, userId, identity.email]
  );
}

function _cleanName(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60);
}

module.exports = { verifyIdToken, providerConfigured, findOrCreateUser, linkIdentity, listIdentities, _jwks };
