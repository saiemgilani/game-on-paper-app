// 'game-phone-layout' on a final game page. On a phone (390px): Team Stats opens on the Box Score tab, the tabs
// switch tables, the one sticky "Show only" bar drives Team Stats (the Overall box drops its percentiles on a half,
// so the hydrated island followed the bar) and both player windows, and the team toggle shows one team at a time,
// opening its section. Team Stats follows the EPA chart with the Overall box leading, the section nav hides reading down
// and returns on a scroll up, and the fourth-down explainer starts folded (ACC-2026-0144..0146).
// On desktop none of it shows: every Team Stats table and both team sections are on the page, as before.
// The flag is on, so the clean URL renders the flag-on page for every visitor.
export default async (page, base) => {
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  // the Team Stats island hydrates on load; a span event before that is read from window.gopSpan, but wait anyway so
  // the recording shows the settled page
  await page.locator('astro-island:not([ssr]) #span-stats').waitFor({ state: 'attached', timeout: 30_000 });
  const fail = (msg) => { throw new Error(msg); };
  // A classic scrollbar must not narrow the page when the next chunk arrives.
  const gutter = await page.evaluate(() => {
    return CSS.supports('scrollbar-gutter: stable')
      ? getComputedStyle(document.documentElement).scrollbarGutter === 'stable'
      : getComputedStyle(document.body).overflowY === 'scroll';
  });
  if (!gutter) fail('The game page does not reserve space for the vertical scrollbar');
  // Recreate the flex row before the parser reaches Expected Points. Measure
  // both layouts in one task so the walkthrough never paints the hidden chart.
  const stable = await page.locator('#wp-section').evaluate((wp) => {
    const ep = wp.nextElementSibling;
    if (ep?.id !== 'ep-section') return false;
    const settled = wp.getBoundingClientRect();
    if (!matchMedia('(min-width: 992px)').matches) return ep.getBoundingClientRect().top >= settled.bottom;
    const display = ep.style.display;
    try {
      ep.style.display = 'none';
      const first = wp.getBoundingClientRect();
      return first.left === settled.left && first.width === settled.width;
    } finally {
      ep.style.display = display;
    }
  });
  if (!stable) fail('Win Probability moves as Expected Points arrives or the narrow charts overlap');
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  // is any of the tab's tables on screen (the Box Score has a phone copy and a desktop copy, one of them hidden)
  const table = (tab) => ({
    isVisible: () => page.locator(`#team-stats .table-responsive[data-ptab="${tab}"]`)
      .evaluateAll((ts) => ts.some((t) => t.getClientRects().length > 0 && getComputedStyle(t).visibility !== 'hidden')),
  });
  // the fourth-down explainer is folded by a visually-hidden caption (1px wide and clipped, so isVisible() would say yes)
  const explainerOpen = () => page.locator('#decision-summary-explainer').evaluate((e) => e.getBoundingClientRect().width > 2);
  const awayCol = page.locator('#player-stats > div', { has: page.locator('#away-stats-panel') });
  const homeCol = page.locator('#player-stats > div', { has: page.locator('#home-stats-panel') });

  if (!phone) {
    for (const sel of ['.gp-bar', '.gp-tabs', '.gp-teams']) if (await page.locator(sel).isVisible()) fail(`${sel} shows on desktop`);
    for (const tab of ['box', 'advanced', 'drives', 'st']) if (!(await table(tab).isVisible())) fail(`desktop hides the ${tab} tables`);
    if (!(await awayCol.isVisible()) || !(await homeCol.isVisible())) fail('desktop hides a team section');
    // ACC-2026-0145/0146 are phone-only: the explainer is open with no toggle, and scrolling never hides the nav
    if (await page.locator('#decision-summary-panel').count()) {
      if (await page.locator('[data-gp-explain]').isVisible()) fail('the explainer toggle shows on desktop');
      if (!(await explainerOpen())) fail('the fourth-down explainer is folded on desktop');
    }
    await page.locator('#team-stats-panel').scrollIntoViewIfNeeded();
    await page.mouse.wheel(0, 1200);
    await page.waitForTimeout(800);
    if (await page.evaluate(() => document.documentElement.classList.contains('gp-nav-hidden'))) fail('the section nav hid on desktop');
    await page.waitForTimeout(1700);
    return;
  }

  const tabs = page.locator('.gp-tabs');
  if (!(await tabs.isVisible())) fail('no Team Stats tabs on a phone');
  // ACC-2026-0144: Team Stats follows the EPA chart (Deserved Win % moves after the block), and the Box Score tab
  // leads with the Overall (Binion) box, ESPN's Box Score under it
  const top = (sel) => page.locator(sel).first().evaluate((e) => e.getBoundingClientRect().top + scrollY);
  if (await page.locator('#paper-index-panel').count() && (await top('#team-stats-panel')) > (await top('#paper-index-panel'))) fail('Deserved Win % still sits above Team Stats');
  const overallTop = await page.locator('#team-stats table', { has: page.locator('a[href*="robert_binion"]') }).first().evaluate((e) => e.getBoundingClientRect().top + scrollY);
  const boxTop = await page.locator('#team-stats .d-md-none[data-ptab="box"]').evaluate((e) => e.getBoundingClientRect().top + scrollY);
  if (overallTop > boxTop) fail('the Box Score still leads the Overall box');
  const shows = async (want, where) => {
    for (const tab of ['box', 'advanced', 'drives', 'st']) {
      const v = await table(tab).isVisible();
      if (v !== (tab === want)) fail(`${where}: the ${tab} tables are ${v ? 'shown' : 'hidden'}`);
    }
  };
  await page.locator('#team-stats-panel').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await shows('box', 'first paint');

  // the bar drives the island: the Overall box (Box Score tab) shows its percentile caption on the full game only
  const select = page.locator('#gp-span');
  const values = await select.locator('option').evaluateAll((os) => os.map((o) => o.value));
  const span = values.includes('h1') ? 'h1' : values.find((v) => v !== 'all');
  if (!span) fail('the bar offers no quarter or half');
  const caption = page.locator('#team-stats table', { has: page.locator('a[href*="robert_binion"]') }).locator('caption span');
  if ((await caption.count()) !== 1) fail('the Overall box has no percentile caption on the full game');
  await select.selectOption(span);
  await caption.waitFor({ state: 'detached', timeout: 5000 });
  for (const w of await page.locator(`[data-player-span="${span}"]`).all()) if (await w.getAttribute('hidden') !== null) fail(`a player ${span} window stayed hidden`);
  await page.waitForTimeout(1500);
  await select.selectOption('all');
  await caption.waitFor({ state: 'attached', timeout: 5000 });

  for (const [tab, label] of [['advanced', 'Advanced'], ['drives', 'Drives'], ['st', 'Special Teams'], ['box', 'Box Score']]) {
    await tabs.getByRole('tab', { name: label }).click();
    await shows(tab, label);
    await page.waitForTimeout(1200);
    // a switch made with the strip stuck lands at the section's top with the new tab's first rows below the strip
    // (the jump back up must not bring the section nav back and re-stick the strip lower, over them)
    const first = await page.locator(`#team-stats .table-responsive[data-ptab="${tab}"]`)
      .evaluateAll((ts) => ts.filter((t) => t.getClientRects().length > 0).map((t) => t.getBoundingClientRect().top)[0]);
    const under = await tabs.boundingBox();
    if (first !== undefined && under && first < under.y + under.height - 2) fail(`${label}: the first table starts under the stuck tabs (${first} < ${under.y + under.height})`);
    if (tab === 'advanced') {
      // read down the tab: the bar and the tabs stay stuck under the section nav
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(1000);
      const bar = await page.locator('.gp-bar').boundingBox();
      const strip = await tabs.boundingBox();
      if (!bar || !strip || bar.y > 80 || strip.y < bar.y + bar.height - 2 || strip.y > 160) fail(`the bar and tabs did not stick (bar ${bar?.y}, tabs ${strip?.y})`);
    }
  }

  // ACC-2026-0146: reading down hides the section nav, a scroll up brings it back
  const navHidden = () => page.evaluate(() => document.documentElement.classList.contains('gp-nav-hidden'));
  for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 200); await page.waitForTimeout(150); }
  await page.waitForTimeout(400);
  if (!(await navHidden())) fail('the section nav did not hide on a scroll down');
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(600);
  if (await navHidden()) fail('the section nav did not come back on a scroll up');

  // ACC-2026-0145: the fourth-down explainer starts folded and opens from its toggle
  const explain = page.locator('[data-gp-explain]');
  if (await page.locator('#decision-summary-panel').count()) {
    if ((await explain.count()) !== 1) fail('the fourth-down panel has no explainer toggle');
    // The preview embeds fourth downs under Drives. We left the strip on Box Score.
    if (await page.locator('[data-ptab="drives"] #decision-summary-panel').count()) {
      await tabs.getByRole('tab', { name: 'Drives' }).click();
      await shows('drives', 'fourth-down explainer');
    }
    await explain.scrollIntoViewIfNeeded();
    if (await explainerOpen()) fail('the fourth-down explainer starts open');
    await explain.click();
    await page.waitForTimeout(300);
    if (!(await explainerOpen()) || (await explain.getAttribute('aria-expanded')) !== 'true') fail('the explainer toggle did not open it');
    await page.waitForTimeout(900);
  }

  const teams = page.locator('.gp-teams');
  await teams.scrollIntoViewIfNeeded();
  if (!(await awayCol.isVisible()) || (await homeCol.isVisible())) fail('the toggle does not start on the away team');
  await teams.locator('[data-gp-team="home"]').click();
  await page.waitForTimeout(800);
  if ((await awayCol.isVisible()) || !(await homeCol.isVisible())) fail('the toggle did not switch to the home team');
  // picking a team opens its section: one tap, not the toggle and then [show/hide]
  await page.locator('#home-stats-panel.show').waitFor({ state: 'attached', timeout: 5000 });
  await page.waitForTimeout(2000);
};
