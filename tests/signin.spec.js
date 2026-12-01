const { test, expect, mockBackend, bootApp } = require('./fixtures');

// Sign in with Google (js/auth.js). Google's real SDK is replaced by a tiny
// stand-in with the same API surface — what's under test is
// our wiring: which buttons show, what reaches /auth-oauth, and what happens
// after (straight into the app, or into setup for a brand-new account).
// Server-side token verification is covered by tests/unit/oauth.test.js.

const GIS_STUB = `window.google = { accounts: { id: {
  initialize(c) { window.__gis = c; },
  renderButton(el, o) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'fake-gsi';
    b.textContent = o.text === 'signin_with' ? 'Sign in with Google' : 'Continue with Google';
    b.onclick = () => window.__gis.callback({ credential: 'google-id-token' });
    el.appendChild(b);
  } } } };`;
const GOOGLE = { google: { clientId: 'web-client' } };

async function mockProviders(page, config = GOOGLE) {
  await page.route('**/auth-config', r => r.fulfill({ json: config }));
  await page.route('https://accounts.google.com/gsi/client', r => r.fulfill({ contentType: 'text/javascript', body: GIS_STUB }));
}
// Records every POST to /auth-oauth and answers with `reply(body)`.
async function mockOAuth(page, reply) {
  const calls = [];
  await page.route('**/auth-oauth', (route, req) => {
    const body = req.postDataJSON();
    calls.push(body);
    const { status = 200, json } = reply(body);
    route.fulfill({ status, json });
  });
  return calls;
}
const signedIn = (name = 'Chris', isNew = false) => ({ json: { token: 'tok-oauth', user: { id: 'u1', name, email: 'c@example.com' }, isNew } });

test.describe('sign in with Google', () => {
  test.beforeEach(async ({ page }) => {
    await mockBackend(page);
    await mockProviders(page);
  });

  test('the sign-in screen offers Google (and no Apple yet); password sign-in is tucked away and sign-up is gone', async ({ page }) => {
    await page.goto('/index.html');
    const screen = page.locator('#auth-screen');
    await expect(screen.locator('.fake-gsi')).toHaveText('Continue with Google');
    await expect(screen).not.toContainText('Apple');
    await expect(page.locator('#auth-password-form')).toBeHidden();
    await expect(screen).not.toContainText('Create Account');
    await page.click('#auth-password-toggle');
    await expect(page.locator('#auth-email')).toBeVisible();
    await expect(page.locator('#auth-password-toggle')).toHaveAttribute('aria-expanded', 'true');
  });

  test('Continue with Google signs an existing user straight into the app', async ({ page }) => {
    const calls = await mockOAuth(page, () => signedIn());
    await page.goto('/index.html');
    await page.click('.fake-gsi');
    await expect(page.locator('#app')).toBeVisible();
    await expect(page.locator('#auth-screen')).toBeHidden();
    expect(calls).toEqual([{ provider: 'google', idToken: 'google-id-token' }]);
    expect(await page.evaluate(() => localStorage.getItem('wt_auth_token'))).toBe('tok-oauth');
  });

  test('a brand-new Google account goes into setup with their first name filled in', async ({ page }) => {
    await mockOAuth(page, () => signedIn('Ann Lee', true));
    await page.goto('/index.html');
    await page.click('.fake-gsi');
    await expect(page.locator('#onboarding')).toBeVisible();
    await expect(page.locator('#ob-name-input')).toHaveValue('Ann');
  });

  test('a sign-in the server refuses shows its message and stays on the sign-in screen', async ({ page }) => {
    await mockOAuth(page, () => ({ status: 409, json: { error: 'An account with this email already exists.' } }));
    await page.goto('/index.html');
    await page.click('.fake-gsi');
    await expect(page.locator('#auth-error')).toHaveText('An account with this email already exists.');
    await expect(page.locator('#app')).toBeHidden();
  });

  test('after a password sign-in, the Account modal asks to link Google, and linking works', async ({ page }) => {
    await page.route('**/auth-login', r => r.fulfill({ json: { token: 'tok-pw', user: { id: 'u1', name: 'Chris', email: 'c@example.com' } } }));
    const linked = [];
    await page.route('**/account-identities', (route, req) => {
      if (req.method() === 'POST') linked.push(req.postDataJSON());
      route.fulfill({ json: { identities: linked.map(l => ({ provider: l.provider, email: 'c@gmail.com' })), hasPassword: true } });
    });
    await page.goto('/index.html');
    await page.click('#auth-password-toggle');
    await page.fill('#auth-email', 'c@example.com');
    await page.fill('#auth-password', 'hunter2hunter2');
    await page.press('#auth-password', 'Enter');

    const modal = page.locator('#account-modal');
    await expect(modal).toBeVisible();
    await expect(modal.locator('#account-intro')).toContainText('Password sign-in is being retired');
    await expect(modal).toContainText('Being retired');
    await modal.locator('.fake-gsi').click();
    await expect(modal.locator('.account-method-status.linked')).toContainText('Linked · c@gmail.com');
    expect(linked).toEqual([{ provider: 'google', idToken: 'google-id-token' }]);
  });

  test('sign out goes back to the sign-in screen with the provider buttons', async ({ page }) => {
    await bootApp(page);
    await page.click('#nav-profile');
    await page.click('#profile-view button:has-text("Sign out")');
    await expect(page.locator('#auth-screen .fake-gsi')).toBeVisible();
  });
});

test('with Google not configured (e.g. local dev) the password form shows on its own', async ({ page }) => {
  await mockBackend(page);
  await mockProviders(page, { google: null });
  await page.goto('/index.html');
  await expect(page.locator('#auth-email')).toBeVisible();
  await expect(page.locator('#auth-password-toggle')).toBeHidden();
  await expect(page.locator('#auth-providers')).toBeHidden();
});

test('delete account: needs DELETE typed, then wipes this device and returns to sign-in', async ({ page }) => {
  await mockBackend(page);
  await mockProviders(page);
  await page.route('**/account-identities', r => r.fulfill({ json: { identities: [{ provider: 'google', email: 'c@gmail.com' }], hasPassword: false } }));
  let deleted = null;
  await page.route('**/account-delete', (route, req) => { deleted = req.postDataJSON(); route.fulfill({ json: { ok: true } }); });

  // Not bootApp(): its init script would put the token back after the reload.
  await page.goto('/index.html');
  await page.evaluate(() => {
    localStorage.setItem('wt_auth_token', 'tok');
    localStorage.setItem('wt_onboarded', '1');
    localStorage.setItem('wt_profiles', JSON.stringify(['Chris']));
    localStorage.setItem('wt_active_profile', 'Chris');
    localStorage.setItem('wt_theme', 'light');
  });
  await page.reload();
  await expect(page.locator('#app')).toBeVisible();

  await page.click('#nav-profile');
  await page.click('#profile-view button:has-text("Account & sign-in")');
  const btn = page.locator('#account-delete-btn');
  await expect(page.locator('#account-modal')).toContainText('Linked · c@gmail.com');
  await expect(btn).toBeDisabled();
  await page.fill('#account-delete-input', 'delete');
  await expect(btn).toBeDisabled();
  await page.fill('#account-delete-input', 'DELETE');
  await btn.click();

  await expect(page.locator('#auth-note')).toHaveText('Your account and all its data have been deleted.');
  expect(deleted).toEqual({ confirm: 'DELETE' });
  const keys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('wt_')));
  expect(keys).toEqual(['wt_theme']);
});
