// GET  /api/account-identities                       → { identities:[{provider,email,linkedAt}], hasPassword }
// POST /api/account-identities  { provider, idToken } → links that Google/Apple account to the signed-in user
//
// Linking is how someone whose Google/Apple email differs from the one they
// registered with (e.g. Apple's "Hide My Email" relay address) moves an
// existing password account over.
const { getPool } = require('./_db');
const { requireAuth, ok, err } = require('./_auth');
const { verifyIdToken, linkIdentity, listIdentities } = require('./_oauth');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, body: '' };
  if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return err('Method not allowed', 405);

  let user;
  try { user = await requireAuth(event); } catch (e) { return err(e.message, e.status || 401); }
  const pool = getPool();

  try {
    if (event.httpMethod === 'POST') {
      let body;
      try { body = JSON.parse(event.body || '{}'); } catch { return err('Invalid JSON'); }
      if (!body.provider || !body.idToken) return err('provider and idToken required');
      const identity = await verifyIdToken(body.provider, body.idToken);
      await linkIdentity(pool, user.id, identity);
    }
    return ok(await listIdentities(pool, user.id));
  } catch (e) {
    if (e.status) return err(e.message, e.status);
    console.error('account-identities failed', e);
    return err('Something went wrong — please try again', 500);
  }
};
