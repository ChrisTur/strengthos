const { test, expect, mockBackend, bootApp, goToView } = require('./fixtures');

const set = (weight, reps) => ({ weight: String(weight), reps: String(reps), done: true });
const session = (id, date, exercises, dayIdx = 0) => ({ id, date, dayIdx, exercises, notes: '' });

// Mon 2 Nov – Wed 4 Nov 2026, then Mon 9 Nov (twice). Expected XP:
//   S1 Mon  : workout 50 + 2 sets 6                          =  56
//   S2 Tue  : workout 50 + 2 sets 6 + bench PR 25            =  81
//   S3 Wed  : workout 50 + 1 set 3 + hat-trick (3rd day) 75  = 128
//   S4 Mon+1: workout 50 + 1 set 3 + 2-week streak 5         =  58  (110 ties, not a PR)
//   S5 same day as S4: 1 set 3 only (no second "workout" bonus) = 3
//   total 326 → level 1 (level 1→2 costs 400 on the spec curve, 200 × (L+1)),
//   2,474 XP short of Bronze Mover at level 5 (74 + 600 + 800 + 1,000)
const HISTORY = [
  session(1, '2026-11-02', [{ name: 'Barbell Bench Press', sets: [set(100, 5), set(100, 5)] }]),
  session(2, '2026-11-03', [{ name: 'Barbell Bench Press', sets: [set(110, 5), set(105, 5)] }]),
  session(3, '2026-11-04', [{ name: 'Barbell Back Squat', sets: [set(200, 5)] }]),
  session(4, '2026-11-09', [{ name: 'Barbell Bench Press', sets: [set(110, 5)] }]),
  session(5, '2026-11-09', [{ name: 'Lateral Raises', sets: [set(20, 15)] }], -1),
];

test.describe('XP & levels', () => {
  test('ledger awards workout, sets, PRs, hat-trick and streak XP exactly once each', async ({ page }) => {
    await mockBackend(page);
    await bootApp(page);
    const r = await page.evaluate(h => {
      const l = computeXPLedger(h);
      return { per: l.list.map(e => e.xp), total: l.total, info: levelInfo(l.total),
               firstPR: l.byId[1].items.some(i => i.pr), secondPR: l.byId[2].items.some(i => i.pr) };
    }, HISTORY);
    expect(r.per).toEqual([56, 81, 128, 58, 3]);
    expect(r.total).toBe(326);
    expect(r.info.level).toBe(1);
    expect(r.info.into).toBe(326);
    expect(r.info.rank.name).toBe('Rookie');
    expect(r.info.toNextRank).toBe(2474);
    expect(r.firstPR).toBe(false); // the first time you do a lift isn't a "PR"
    expect(r.secondPR).toBe(true);
  });

  test('spec level curve and titles: 200 × (L+1) per level, titles by level band', async ({ page }) => {
    await mockBackend(page);
    await bootApp(page);
    const r = await page.evaluate(() => {
      // XP needed to *reach* level L from zero
      const at = L => { let t = 0; for (let l = 1; l < L; l++) t += xpToNextLevel(l); return t; };
      return { l14to15: xpToNextLevel(14), titles: [1, 4, 5, 10, 15, 20, 30].map(L => levelInfo(at(L)).rank.name),
               lvl: [0, 399, 400, 999, 1000].map(x => levelInfo(x).level) };
    });
    expect(r.l14to15).toBe(3000); // matches the mockup's "2,340 / 3,000 XP" at level 14
    expect(r.titles).toEqual(['Rookie', 'Rookie', 'Bronze Mover', 'Iron Striker', 'Steel Sprinter', 'Titanium Titan', 'strengthOS Legend']);
    expect(r.lvl).toEqual([1, 1, 2, 2, 3]);
  });

  test('XP is derived from history: Home level card and Progress show the level', async ({ page }) => {
    await mockBackend(page, { sessions: HISTORY });
    await bootApp(page, { view: 'home' });
    const card = page.locator('#home-view .level-card');
    await expect(card.locator('.level-badge')).toHaveAttribute('aria-label', 'Level 1');
    await expect(card.locator('.level-title')).toHaveText('Rookie');
    await expect(card.locator('.level-next')).toHaveText('2,474 XP to Bronze Mover');
    await expect(card).toContainText('326 / 400 XP');
    await goToView(page, 'dashboard');
    await expect(page.locator('#dashboard-view .level-badge')).toHaveAttribute('aria-label', 'Level 1');
    await expect(page.locator('.xp-card')).toContainText('326 XP total');
  });

  test('logging sets shows live XP; a finish that crosses a level shows the full-screen Level Up', async ({ page }) => {
    // HISTORY (326) + one more session (50 + 3 + 5 streak = 58) = 384 XP —
    // 16 short of level 2, so today's first set (50 workout + 3) levels up.
    await mockBackend(page, { sessions: [
      ...HISTORY,
      session(6, '2026-11-10', [{ name: 'Lateral Raises', sets: [set(20, 15)] }], -1),
    ] });
    await bootApp(page, { view: 'home' });
    await expect(page.locator('#home-view .level-badge')).toHaveAttribute('aria-label', 'Level 1');

    await page.click('#nav-log');
    await page.locator('.ex-table input[placeholder="lbs"]').first().fill('135');
    await page.locator('.ex-table input[placeholder="reps"]').first().fill('8');
    await expect(page.locator('#session-xp')).toContainText('XP');

    await page.click('button:has-text("Finish")');
    const lu = page.locator('#levelup');
    await expect(lu).toBeVisible();
    await expect(lu.locator('.lu-kicker')).toContainText('LEVEL UP');
    await expect(lu.locator('.lu-badge')).toContainText('2');
    await expect(lu.locator('.lu-title')).toHaveText('Rookie');
    await expect(lu.locator('.lu-next')).toContainText('Bronze Mover');
    await expect(lu.locator('.cta-ghost')).toBeFocused();
    await lu.locator('button:has-text("Keep going")').click();
    await expect(lu).toHaveCount(0);

    // The summary is still underneath, with the itemised XP.
    const modal = page.locator('#completion-content');
    await expect(modal.locator('.xp-gain')).toContainText('XP');
    await expect(modal.locator('.xp-item', { hasText: 'Workout complete' })).toContainText('+50');
    await page.click('#completion-modal button:has-text("Done")');
    await page.click('#nav-home');
    await expect(page.locator('#home-view .level-badge')).toHaveAttribute('aria-label', 'Level 2');
  });

  test('a finish that does not cross a level shows no Level Up', async ({ page }) => {
    await mockBackend(page, { sessions: HISTORY.slice(0, 1) });
    await bootApp(page);
    await page.locator('.ex-table input[placeholder="lbs"]').first().fill('135');
    await page.locator('.ex-table input[placeholder="reps"]').first().fill('8');
    await page.click('button:has-text("Finish")');
    await expect(page.locator('#completion-content .xp-gain')).toBeVisible();
    await expect(page.locator('#levelup')).toHaveCount(0);
  });
});
