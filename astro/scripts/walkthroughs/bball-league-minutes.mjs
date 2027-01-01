// Projected minutes ('bball-league-minutes'; the evidence build forces every 'preview' flag on): the league's table, most minutes first, then sorted by
// the change from the season average, then one team. Days with no game ahead show the note instead.
const column = (page, n) => page.locator(`#league-minutes-table tbody td:nth-child(${n})`).allTextContents().then((c) => c.map((t) => t.trim()).filter((t) => t !== '—').map((t) => Number(t.replace('−', '-'))));
const falling = (v, what) => { if (v.some((x, i) => i > 0 && x > v[i - 1])) throw new Error(`${what} not descending`); };

export default async (page, base) => {
  await page.goto(base + '/nba/players/minutes', { waitUntil: 'networkidle', timeout: 90_000 });
  if (await page.locator('#league-minutes-none').count()) { await page.waitForTimeout(2000); return; }
  falling(await column(page, 3), 'minutes');
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1000);
  await page.mouse.wheel(0, -600);
  // on a phone the heading sits past the table's edge
  const change = page.locator('#league-minutes-table thead a', { hasText: 'avg.' });
  await change.scrollIntoViewIfNeeded();
  await Promise.all([page.waitForURL(/sort=change/, { timeout: 60_000 }), change.click()]);
  await page.waitForLoadState('networkidle');
  falling(await column(page, 7), 'change');
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/team=\d+/, { timeout: 60_000 }), page.selectOption('#league-minutes-team', { index: 1 })]);
  await page.waitForLoadState('networkidle');
  const players = await page.locator('#league-minutes-table tbody tr').count();
  if (!players || players > 30) throw new Error(`${players} players on one team`);
  await page.waitForTimeout(2000);
};
