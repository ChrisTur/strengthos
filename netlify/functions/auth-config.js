// GET /api/auth-config — whether to show the Google button, and the *public*
// client ID the browser needs to start Google sign-in. Read from an
// environment variable so nothing is hard-coded per deployment; with it unset
// there's no Google button and the password form shows instead.
// (Sign in with Apple is planned for the native app, so it isn't offered here.)
const { ok, err } = require('./_auth');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, body: '' };
  if (event.httpMethod !== 'GET') return err('Method not allowed', 405);

  const googleId = (process.env.GOOGLE_CLIENT_ID || '').split(',')[0].trim();
  return {
    ...ok({ google: googleId ? { clientId: googleId } : null }),
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  };
};
