const { test, expect, mockBackend } = require('./fixtures');

// The setup wizard on a phone. It used to centre each step with
// align-items:center inside a fixed, non-scrolling overlay, so step 2's plan
// cards (far taller than a phone screen) were cut off at both ends with no way
// to scroll — new Google accounts land here straight after sign-in.
test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

test('setup wizard scrolls on a phone and every step is reachable', async ({ page }) => {
  await mockBackend(page);
  await page.route('**/auth-config', r => r.fulfill({ json: { google: null } }));
  await page.goto('/index.html');
  await page.evaluate(() => { document.getElementById('auth-screen').style.display = 'none'; showOnboarding(); });

  await page.fill('#ob-name-input', 'Chris');
  await page.click('#ob-step-1 .ob-btn');

  const overlay = page.locator('#onboarding');
  const scroll = () => overlay.evaluate(el => ({ top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight }));
  // Taller than the screen, scrollable, and starting at the top (Back + heading visible).
  const s = await scroll();
  expect(s.height).toBeGreaterThan(s.view);
  expect(s.top).toBe(0);
  await expect(page.locator('#ob-step-2 .ob-back')).toBeInViewport();
  await expect(page.locator('#ob-step-2 .ob-title')).toBeInViewport();

  // Pick the first plan; Continue is pinned to the bottom so it's reachable without scrolling.
  await page.locator('.ob-persona-card').first().click();
  await expect(page.locator('#ob-program-btn')).toBeInViewport();
  await expect(page.locator('#ob-program-btn')).toBeEnabled();

  // Cards further down can be scrolled to and picked.
  const last = page.locator('.ob-persona-card').last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  expect((await scroll()).top).toBeGreaterThan(0);
  await last.click();
  await page.click('#ob-program-btn');

  // The next step starts at its own top, not where step 2 was scrolled to.
  await expect(page.locator('#ob-step-3')).toBeVisible();
  expect((await scroll()).top).toBe(0);
  await expect(page.locator('#ob-step-3 .ob-back')).toBeInViewport();
});
