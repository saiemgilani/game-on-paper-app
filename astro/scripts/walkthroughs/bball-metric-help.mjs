// The men's college basketball leaderboard (the evidence build forces every 'preview' flag on, 'bball-metric-help' and
// the basketball leagues with it): tap a column's "?", check the popover shows the basketball entry, then follow its
// link and check it lands on that term's anchor on /glossary/.
export default async (page, base) => {
  const res = await page.goto(base + '/mbb/leaderboards', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto /mbb/leaderboards failed: status ${res ? res.status() : '(no response)'}`);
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
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/\/glossary\/#/, { timeout: 30_000 }), link.click()]);
  const anchor = href.split('#')[1];
  const entry = page.locator(`[id="${anchor}"]`);
  await entry.waitFor({ state: 'visible', timeout: 10_000 });
  if (!(await entry.evaluate((e) => (e.closest('[data-sports]')?.dataset.sports ?? '').split(' ').includes('basketball')))) {
    throw new Error(`${href} lands on a term that is not basketball's`);
  }
  await page.waitForTimeout(1500);
};
