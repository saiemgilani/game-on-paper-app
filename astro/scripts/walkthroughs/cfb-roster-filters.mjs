// The team roster page's filters (under 'cfb-depth-chart'): the transfers, then the freshman quarterbacks.
export default async (page, base) => {
  await page.goto(base + '/team/61/roster?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1500);
  const shown = () => page.locator('tr[data-player]:visible').count();
  const all = await shown();
  await page.locator('[data-depth-filter="show"]').selectOption('transfer');
  const transfers = await shown();
  if (!transfers || transfers >= all) throw new Error(`expected some of the ${all} players, got ${transfers}`);
  await page.waitForTimeout(1500);
  await page.locator('[data-depth-filter="show"]').selectOption('');
  await page.locator('[data-depth-filter="group"]').selectOption({ label: 'Quarterbacks' });
  await page.locator('[data-depth-filter="class"]').selectOption('FR');
  await page.waitForTimeout(2000);
};
