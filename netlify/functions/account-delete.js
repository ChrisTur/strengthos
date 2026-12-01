// POST /api/account-delete  { confirm: 'DELETE' }
// Permanently deletes the signed-in user. Every table references users(id)
// with ON DELETE CASCADE, so sessions, drafts, settings, body weight, auth
// sessions and linked Google/Apple identities all go with it.
// (App Store rule: an app that lets you create an account must let you delete it.)
const { getPool } = require('./_db');
const { requireAuth, ok, err } = require('./_auth');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, body: '' };
  if (event.httpMethod !== 'POST') return err('Method not allowed', 405);

  let user;
  try { user = await requireAuth(event); } catch (e) { return err(e.message, e.status || 401); }

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return err('Invalid JSON'); }
  if (body.confirm !== 'DELETE') return err('Type DELETE to confirm');

  await getPool().query('DELETE FROM users WHERE id=$1', [user.id]);
  return ok({ ok: true });
};
