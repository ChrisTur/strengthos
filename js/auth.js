// ── Sign in with Google ───────────────────────────────────────────────────────
// The sign-in screen, the "Account" modal (linked sign-in methods + delete
// account) and the glue between Google's browser SDK and our API.
//
// Google hands the browser an ID token; we post it to /auth-oauth, which
// verifies it server-side (netlify/functions/_oauth.js) and returns our own
// session token — exactly like the old password login did.
//
// Whether the Google button appears comes from /auth-config (an env var on
// Netlify); without it (e.g. local dev) the password form shows instead.
// Sign in with Apple is planned for the native app: the server side in
// _oauth.js already supports it, the browser side was removed for now.

const GIS_SRC = 'https://accounts.google.com/gsi/client';

let _authCfg = null;
let _googleReady = false;
let _googleIntent = 'signin'; // 'signin' on the sign-in screen, 'link' in the Account modal
const _scripts = {};

function _loadScript(src) {
  if (!_scripts[src]) {
    _scripts[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = resolve;
      s.onerror = () => { delete _scripts[src]; s.remove(); reject(new Error('Could not load ' + src)); };
      document.head.appendChild(s);
    });
  }
  return _scripts[src];
}

async function loadAuthConfig() {
  if (_authCfg) return _authCfg;
  try { _authCfg = await apiAuthConfig(); }
  catch { return { google: null }; } // offline — don't cache, try again next time
  return _authCfg;
}

// ── Sign-in screen ────────────────────────────────────────────────────────────
async function showAuthScreen(message) {
  document.getElementById('auth-screen').style.display = 'flex';
  _authSetError('');
  const note = document.getElementById('auth-note');
  note.textContent = message || '';
  note.style.display = message ? '' : 'none';
  _googleIntent = 'signin';

  const cfg = await loadAuthConfig();
  const hasProvider = !!cfg.google;
  document.getElementById('auth-providers').style.display = hasProvider ? '' : 'none';
  document.getElementById('auth-password-toggle').style.display = hasProvider ? '' : 'none';
  togglePasswordSignIn(!hasProvider);

  if (cfg.google) _renderGoogleButton(document.getElementById('auth-google-btn'), 'continue_with');
}

function togglePasswordSignIn(open) {
  const form = document.getElementById('auth-password-form');
  const show = open === undefined ? form.style.display === 'none' : open;
  form.style.display = show ? '' : 'none';
  document.getElementById('auth-password-toggle').setAttribute('aria-expanded', String(show));
  if (show) setTimeout(() => document.getElementById('auth-email').focus(), 50);
}

function _authSetError(msg) {
  const el = document.getElementById('auth-error');
  el.textContent = msg || '';
  el.style.display = msg ? '' : 'none';
}

function _authBusy(busy) {
  document.getElementById('auth-screen').classList.toggle('auth-busy', busy);
}

// Legacy email + password sign-in, for accounts created before Google sign-in.
async function authSubmit() {
  const btn = document.getElementById('auth-submit-btn');
  _authSetError('');
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!email || !password) { _authSetError('Email and password required'); return; }
  btn.disabled = true; btn.textContent = 'Signing in…';
  try {
    await apiLogin(email, password);
    document.getElementById('auth-password').value = '';
    await _hydrateAndLaunch();
    _nudgeToLinkProvider();
  } catch (e) {
    _authSetError(e.message);
  } finally {
    btn.disabled = false; btn.textContent = 'Sign in';
  }
}

async function _completeOAuth(provider, idToken) {
  if (!idToken) { _authSetError('Sign-in didn’t complete — please try again.'); return; }
  _authSetError('');
  _authBusy(true);
  try {
    const data = await apiOAuth(provider, idToken);
    if (data.isNew) _startNewAccount(data.user);
    else await _hydrateAndLaunch();
  } catch (e) {
    _authSetError(e.message);
  } finally {
    _authBusy(false);
  }
}

// A brand-new account goes through the setup wizard, with the name from
// Google filled in (first name — it's "what should we call you?").
function _startNewAccount(user) {
  document.getElementById('auth-screen').style.display = 'none';
  localStorage.removeItem('wt_onboarded');
  showOnboarding();
  const first = String((user && user.name) || '').trim().split(/\s+/)[0];
  if (first) document.getElementById('ob-name-input').value = first;
}

// ── Google (Google Identity Services) ─────────────────────────────────────────
async function _renderGoogleButton(el, text) {
  const cfg = await loadAuthConfig();
  if (!cfg.google || !el) return;
  try { await _loadScript(GIS_SRC); }
  catch { el.innerHTML = '<div class="auth-provider-error">Couldn’t load Google sign-in. Check your connection.</div>'; return; }
  if (!_googleReady) {
    google.accounts.id.initialize({
      client_id: cfg.google.clientId,
      callback: _onGoogleCredential,
      ux_mode: 'popup',
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    _googleReady = true;
  }
  el.innerHTML = '';
  google.accounts.id.renderButton(el, {
    type: 'standard', theme: 'filled_black', size: 'large', shape: 'pill',
    text, logo_alignment: 'center', width: Math.min(Math.max(el.clientWidth, 200), 400),
  });
}

function _onGoogleCredential(resp) {
  const token = resp && resp.credential;
  if (_googleIntent === 'link') _linkProvider('google', token);
  else _completeOAuth('google', token);
}

// ── Account modal: sign-in methods + delete account ───────────────────────────
const PROVIDER_LABELS = { google: 'Google', apple: 'Apple' }; // Apple: linked from the future native app

async function openAccountModal() {
  closeProfileDropdown();
  document.getElementById('account-modal').style.display = 'flex';
  document.getElementById('account-delete-input').value = '';
  _accountDeleteInputChanged();
  _accountSetError('');
  _googleIntent = 'link';
  await renderAccountModal();
}

function closeAccountModal() {
  document.getElementById('account-modal').style.display = 'none';
  _googleIntent = 'signin';
}

async function renderAccountModal(data) {
  const list = document.getElementById('account-methods');
  if (!data) {
    list.innerHTML = '<div class="account-loading">Loading…</div>';
    try { data = await apiIdentities(); }
    catch (e) { list.innerHTML = ''; _accountSetError(e.message || 'Couldn’t load your sign-in methods.'); return; }
  }
  const cfg = await loadAuthConfig();
  const linked = {};
  (data.identities || []).forEach(i => { linked[i.provider] = i; });

  const rows = ['google', 'apple'].filter(p => linked[p] || cfg[p]).map(p => {
    const id = linked[p];
    return `<div class="account-method">
      <div class="account-method-name">${PROVIDER_LABELS[p]}</div>
      ${id
        ? `<div class="account-method-status linked">Linked${id.email ? ' · ' + escapeHtml(id.email) : ''}</div>`
        : '<div class="account-link-google" id="account-google-btn"></div>'}
    </div>`;
  });
  if (data.hasPassword) {
    rows.push(`<div class="account-method"><div class="account-method-name">Email &amp; password</div>
      <div class="account-method-status">${!(data.identities || []).length ? 'Being retired — link Google above' : 'Still works for now'}</div></div>`);
  }
  list.innerHTML = rows.join('') || '<div class="account-loading">No sign-in methods available.</div>';
  const gBtn = document.getElementById('account-google-btn');
  if (gBtn) _renderGoogleButton(gBtn, 'signin_with');
}

async function _linkProvider(provider, idToken) {
  if (!idToken) { _accountSetError('Linking didn’t complete — please try again.'); return; }
  _accountSetError('');
  try {
    const data = await apiLinkIdentity(provider, idToken);
    await renderAccountModal(data);
  } catch (e) {
    _accountSetError(e.message);
  }
}

function _accountSetError(msg) {
  const el = document.getElementById('account-error');
  el.textContent = msg || '';
  el.style.display = msg ? '' : 'none';
}

// After an old-style password sign-in, open the Account modal once so the
// person can link Google before password sign-in goes away.
async function _nudgeToLinkProvider() {
  const cfg = await loadAuthConfig();
  if (!cfg.google) return;
  try {
    const data = await apiIdentities();
    if ((data.identities || []).length) return;
    await openAccountModal();
    document.getElementById('account-intro').textContent =
      'Password sign-in is being retired. Link your Google account now so you can keep signing in to this account.';
  } catch { /* non-essential */ }
}

function _accountDeleteInputChanged() {
  const v = document.getElementById('account-delete-input').value.trim();
  document.getElementById('account-delete-btn').disabled = v !== 'DELETE';
}

async function confirmDeleteAccount() {
  const btn = document.getElementById('account-delete-btn');
  if (document.getElementById('account-delete-input').value.trim() !== 'DELETE') return;
  btn.disabled = true; btn.textContent = 'Deleting…';
  try {
    await apiDeleteAccount();
  } catch (e) {
    _accountSetError(e.message);
    btn.disabled = false; btn.textContent = 'Delete my account';
    return;
  }
  // The account is gone server-side; remove everything this device kept for
  // it too (workouts, drafts, plans…) so none of it is merged into whichever
  // account signs in here next. The theme is a device preference — keep it.
  wipeLocalAccountData();
  sessionStorage.setItem('wt_auth_note', 'Your account and all its data have been deleted.');
  location.reload();
}

function wipeLocalAccountData() {
  Object.keys(localStorage)
    .filter(k => k.startsWith('wt_') && k !== 'wt_theme')
    .forEach(k => localStorage.removeItem(k));
}

