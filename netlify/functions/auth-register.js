// POST /api/auth-register — retired. New accounts are created by signing in
// with Google or Apple (see auth-oauth.js). Kept as an explicit 410 so an
// out-of-date cached copy of the app gets a clear message instead of a 404.
const { err } = require('./_auth');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, body: '' };
  return err('Creating an account with a password is no longer supported \u2014 continue with Google or Apple instead.', 410);
};
