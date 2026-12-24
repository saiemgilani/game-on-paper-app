// The career chart under the player comparison ('bball-career-chart'): LeBron James and Stephen Curry, the stat changed and then the careers lined up
// by age. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/nba/players/compare?ids=2544,201939&season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const chart = page.locator('#career-chart');
  await chart.scrollIntoViewIfNeeded();
  if ((await chart.locator('[data-career]').count()) !== 2) throw new Error('expected a line for each player');
  await page.waitForTimeout(1200);
  const pick = async (id, label) => {
    const from = page.url();
    await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), page.locator(id).selectOption({ label })]);
    await page.waitForLoadState('networkidle');
    await chart.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
  };
  await pick('#career-stat', 'TS%');
  await pick('#career-align', 'By age');
  await chart.locator('summary').click();
  if (!(await chart.locator('tbody tr').first().innerText()).match(/%/)) throw new Error('the table does not show the stat');
  await page.waitForTimeout(1200);
};
