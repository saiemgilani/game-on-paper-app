// The build-your-own player table ('bball-player-table', 2025-26, a finished season): a stat added, percentiles shown, the table sorted by
// the new stat, then saved as an image ('bball-save-image'). The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/nba/players/table?seasons=2026&stats=pts,ts,usg&min=1000', { waitUntil: 'networkidle', timeout: 90_000 });
  const heads = page.locator('#player-table-board thead th');
  const before = await heads.count();
  const go = async (act) => {
    const from = page.url();
    await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), act()]);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1000);
  };
  await go(() => page.locator('#player-table-add').selectOption({ label: 'BPM' }));
  if ((await heads.count()) !== before + 1) throw new Error('the added stat has no column');
  await go(() => page.locator('#player-table-show').selectOption({ label: 'Percentiles' }));
  await go(() => heads.locator('a', { hasText: 'BPM' }).click());
  if ((await page.locator('#player-table-board th[aria-sort]').innerText()).trim() !== 'BPM') throw new Error('the table is not sorted by the new stat');
  await go(() => page.locator('#player-table-show').selectOption({ label: 'Change from last season' }));
  if (!(await page.locator('#player-table').innerText()).includes('A change needs those minutes in both seasons')) throw new Error('the change view did not open');
  const save = page.locator('#save-image');
  await save.scrollIntoViewIfNeeded();
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), save.click()]);
  if (!file.suggestedFilename().endsWith('.png')) throw new Error(`saved ${file.suggestedFilename()}`);
  await page.waitForTimeout(1500);
};
