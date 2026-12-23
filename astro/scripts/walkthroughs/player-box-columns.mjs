// ACC-2026-0450 ('player-box-columns'): the box-score columns on the football player boards. Opens the college passing
// board, brings its new columns into view, sorts by Pass TD from the menu, then opens 2013, whose Sacks Taken are blank.
export default async (page, base) => {
  await page.goto(base + '/year/2025/players/passing', { waitUntil: 'networkidle', timeout: 90_000 });
  for (const t of ['Cmp', 'Att', 'Cmp %', 'Pass Yds', 'Yards/Att', 'Pass TD', 'Sacks Taken']) {
    if ((await page.locator('th', { hasText: t }).count()) < 1) throw new Error(`no ${t} column`);
  }
  await page.locator('th', { hasText: 'Sacks Taken' }).last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  // the dropdown is a client:idle island; a change before it hydrates does nothing
  const selects = page.locator('astro-island:not([ssr]) form select');
  await selects.first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/\?sort=passing_td/, { timeout: 60_000 }), selects.nth(2).selectOption('passing_td')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await page.goto(base + '/year/2013/players/passing', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('th', { hasText: 'Sacks Taken' }).last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
};
