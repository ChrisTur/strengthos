const { test, expect, mockBackend, bootApp, goToView } = require('./fixtures');

// The redesigned shell: bottom tab bar, Home, Profile (strengthOS mockups).

const set = (weight, reps) => ({ weight: String(weight), reps: String(reps), done: true });
const today = () => {
  const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test.describe('tab bar and Home', () => {
  test('the app opens on Home, and each tab shows its view and marks itself current', async ({ page }) => {
    await mockBackend(page);
    await bootApp(page, { view: 'home' });
    await expect(page.locator('#home-view')).toBeVisible();
    await expect(page.locator('#nav-home')).toHaveAttribute('aria-current', 'page');
    for (const [tab, heading] of [['dashboard', 'Progress'], ['history', 'History'], ['profile', 'Profile']]) {
      await goToView(page, tab);
      await expect(page.locator(`#${tab}-view .view-head h1`)).toHaveText(heading);
      await expect(page.locator(`#nav-${tab}`)).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('#home-view')).toBeHidden();
    }
    await goToView(page, 'home');
    await expect(page.locator('#home-view .home-name')).toHaveText('Chris');
  });

  test('Home greets you, shows the streak, and Start workout opens today in the log', async ({ page }) => {
    await mockBackend(page);
    await bootApp(page, { view: 'home' });
    await expect(page.locator('.home-greet')).toHaveText(/Good (morning|afternoon|evening)|Up late/);
    await expect(page.locator('.streak-pill')).toHaveAttribute('aria-label', /^0-week streak/);
    const start = page.locator('#home-view .cta', { hasText: /Start workout|bonus workout/ });
    await start.click();
    await expect(page.locator('#log-view')).toBeVisible();
    await expect(page.locator('#nav-log')).toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(() => activeDate === TODAY)).toBe(true);
  });

  test('a workout finished today turns the Today card into a done card with its XP', async ({ page }) => {
    await mockBackend(page, { sessions: [
      { id: 1, date: today(), dayIdx: 0, notes: '', exercises: [{ name: 'Barbell Bench Press', sets: [set(135, 8), set(135, 8)] }] },
    ] });
    await bootApp(page, { view: 'home' });
    const card = page.locator('#home-view .today-card');
    await expect(card).toHaveClass(/is-done/);
    await expect(card.locator('.today-xp')).toHaveText('+56'); // 50 workout + 2 sets × 3
    await expect(page.locator('.ws-day.is-today')).toHaveClass(/ws-done/);
  });

  test('the ▶ tab always opens today, even after browsing another week', async ({ page }) => {
    await mockBackend(page);
    await bootApp(page);
    await page.click('button[aria-label="Next week"]');
    await page.locator('.day-pill').first().click();
    await goToView(page, 'home');
    await page.click('#nav-log');
    expect(await page.evaluate(() => activeDate === TODAY && weekOffset === 0)).toBe(true);
  });
});

test.describe('Profile tab', () => {
  test('lists the settings, and switching profile updates Home', async ({ page }) => {
    await mockBackend(page);
    await bootApp(page, { view: 'home' });
    await page.evaluate(() => saveProfiles(['Chris', 'Sam']));
    await goToView(page, 'profile');
    const view = page.locator('#profile-view');
    for (const label of ['Goal', 'Training preferences', 'Body weight', 'Plate & 1RM calculator', 'Account & sign-in', 'Sign out']) {
      await expect(view.locator('.list-row-btn', { hasText: label })).toBeVisible();
    }
    await expect(view.locator('.profile-row.is-current')).toContainText('Chris');
    await view.locator('.profile-row-main', { hasText: 'Sam' }).click();
    await expect(view.locator('.profile-row.is-current')).toContainText('Sam');
    await goToView(page, 'home');
    await expect(page.locator('.home-name')).toHaveText('Sam');
  });

  test('settings entries open their dialogs', async ({ page }) => {
    await mockBackend(page);
    await bootApp(page, { view: 'home' });
    await goToView(page, 'profile');
    await page.click('#profile-view .list-row-btn:has-text("Plate & 1RM calculator")');
    await expect(page.locator('#plate-modal')).toBeVisible();
  });

  test('the app is dark-only — no light-mode toggle, dark theme on load', async ({ page }) => {
    await mockBackend(page);
    await page.addInitScript(() => localStorage.setItem('wt_theme', 'light')); // an old saved preference
    await bootApp(page, { view: 'home' });
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('dark');
    await expect(page.locator('text=Light mode')).toHaveCount(0);
    await expect(page.locator('text=Dark mode')).toHaveCount(0);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('no sideways scrolling on any tab, and the tab bar stays on screen', async ({ page }) => {
    await mockBackend(page);
    await bootApp(page, { view: 'home' });
    for (const tab of ['home', 'dashboard', 'log', 'history', 'profile']) {
      await page.click(`#nav-${tab}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `horizontal overflow on ${tab}`).toBeLessThanOrEqual(0);
      await expect(page.locator('.tabbar')).toBeInViewport();
    }
  });
});
