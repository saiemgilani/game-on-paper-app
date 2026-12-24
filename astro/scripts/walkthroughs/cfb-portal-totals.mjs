// The Transfer Portal totals ('cfb-portal-totals'): last season's page, one position, then the team table sorted by net.
// Not named on a PR's walkthrough line: the evidence branch is public and the owner reviews this page privately.
export default async (page, base) => {
  await page.goto(base + '/portal?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const table = page.locator('#portal-team-table');
  await table.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/pos=QB/, { timeout: 60_000 }), page.locator('#portal-position').selectOption({ label: 'QB' })]);
  await table.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await table.scrollIntoViewIfNeeded();
  await Promise.all([page.waitForURL(/sort=net/, { timeout: 60_000 }), table.locator('thead a', { hasText: 'Net' }).click()]);
  if ((await table.locator('th[aria-sort="descending"]').innerText()).trim() !== 'Net') throw new Error('expected the Net sort');
  await page.waitForTimeout(1500);
};
