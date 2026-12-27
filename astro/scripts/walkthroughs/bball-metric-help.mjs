// The men's college basketball leaderboard for 2025-26, a finished season (2026-27 has no rows yet, so no table). The
// evidence build forces every 'preview' flag on, 'bball-metric-help' and the basketball leagues with it. Tap a
// column's "?", check the popover opens with a glossary link, then follow it to the basketball term's own page
// ('glossary-term-pages', on in that build too), or to its anchor on the glossary where that flag is off.
export default async (page, base) => {
  const res = await page.goto(base + '/mbb/leaderboards?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto /mbb/leaderboards?season=2026 failed: status ${res ? res.status() : '(no response)'}`);
  if (!(await page.locator('#lb-table').count())) throw new Error('the board rendered no table (no rows for the season?)');
  const btn = page.locator('th button.metric-help-btn').first();
  const target = await btn.getAttribute('popovertarget');
  if (!target) throw new Error('no "?" on any column of the board');
  await btn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await btn.click();
  const pop = page.locator(`#${target}`);
  await pop.waitFor({ state: 'visible', timeout: 5000 });
  const link = pop.locator('a').first();
  if ((await link.count()) !== 1) throw new Error(`popover ${target} has no glossary link`);
  const href = await link.getAttribute('href');
  const name = (await link.innerText()).trim();
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/\/glossary\/[#a-z]/, { timeout: 30_000 }), link.click()]);
  if (!href.includes('#')) {
    if ((await page.locator('h1').first().innerText()).trim() !== name) throw new Error(`${href} is not the page of ${name}`);
    await page.waitForTimeout(1500);
    return;
  }
  const anchor = href.split('#')[1];
  const entry = page.locator(`[id="${anchor}"]`);
  await entry.waitFor({ state: 'visible', timeout: 10_000 });
  if (!(await entry.evaluate((e) => (e.closest('[data-sports]')?.dataset.sports ?? '').split(' ').includes('basketball')))) {
    throw new Error(`${href} lands on a term that is not basketball's`);
  }
  await page.waitForTimeout(1500);
};
