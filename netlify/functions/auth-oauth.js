// POST /api/auth-oauth  { provider: 'google'|'apple', idToken, name? }
// Signs in (or signs up) with an ID token from Google or Apple.
// `name` is only used for brand-new accounts — Apple hands the user's name to
// the browser on the very first sign-in and never puts it in the token.
const { getPool } = require('./_db');
const { createSession, ok, err } = require('./_auth');
const { verifyIdToken, findOrCreateUser } = require('./_oauth');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, body: '' };
  if (event.httpMethod !== 'POST') return err('Method not allowed', 405);

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return err('Invalid JSON'); }
  const { provider, idToken, name } = body;
  if (!provider || !idToken) return err('provider and idToken required');

  try {
    const identity = await verifyIdToken(provider, idToken);
    const pool = getPool();
    const { user, isNew, linked } = await findOrCreateUser(pool, identity, { name });
    const token = await createSession(user.id);
    return ok({ token, user: { id: user.id, name: user.name, email: user.email }, isNew, linked }, isNew ? 201 : 200);
  } catch (e) {
    if (e.status) return err(e.message, e.status);
    console.error('auth-oauth failed', e);
    return err('Sign-in failed — please try again', 500);
  }
};
