// ACC-2026-0374 / 0383 / 0389 (the evidence build forces every 'preview' flag on): the 2025-26 MBB team scatter of the
// SEC opens on whole logos and the SEC's own medians; switch to the D-I medians and check the URL, the footnote and the
// select follow. Then the Teams leaderboard: pick the SEC in the conference select, check the note, then change the
// column group and check the conference is kept.
export default async (page, base) => {
  await page.goto(base + '/mbb/scatter?season=2026&view=teams&conference=sec', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForSelector('[data-flag="bball-scatter-full-logos"] canvas', { state: 'attached', timeout: 20_000 });
  const medians = page.locator('#nba-medians');
  if ((await medians.locator('option:checked').textContent())?.trim() !== 'SEC medians') throw new Error('the SEC scatter does not open on the SEC medians');
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/medians=di/, { timeout: 60_000 }), medians.selectOption('di')]);
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => document.body.textContent?.includes('dashed lines are the D-I medians'), null, { timeout: 15_000 });
  if ((await page.locator('#nba-medians option:checked').textContent())?.trim() !== 'D-I medians') throw new Error('the medians select did not keep D-I');
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(1500);

  await page.goto(base + '/mbb/leaderboards?season=2026&board=teams', { waitUntil: 'networkidle', timeout: 90_000 });
  const conf = page.locator('#lb-conference');
  await conf.waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/conference=sec/, { timeout: 60_000 }), conf.selectOption({ label: 'SEC' })]);
  await page.waitForLoadState('networkidle');
  await page.locator('#lb-conference-note').waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(1000);
  const group = page.locator('#lb-group');
  const next = await group.locator('option:not(:checked)').first().getAttribute('value');
  const before = page.url();
  await Promise.all([page.waitForURL((u) => u.href !== before, { timeout: 60_000 }), group.selectOption(next)]);
  await page.waitForLoadState('networkidle');
  if (!/conference=sec/.test(page.url())) throw new Error(`the column group dropped the conference: ${page.url()}`);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);
};
