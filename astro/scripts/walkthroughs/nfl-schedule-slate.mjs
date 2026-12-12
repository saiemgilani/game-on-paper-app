// The NFL's Schedule panel and scoreboard sorts (ACC-2026-0361): Kansas City 2026's Schedule panel (the games still to
// play, then one game's pregame page), then /nfl in its live-first order, each sort from the #slate-sort row and back to
// live first. Behind 'nfl-projected-schedule' and 'nfl-slate-sorts' (both 'preview'): pass WALKTHROUGH_COOKIE (see
// README.md) or run against a tree with the flags forced on. A panel or row the page does not draw is skipped, and the
// flow says so.
const pre = process.env.WALKTHROUGH_COOKIE ? '/preview' : '';
export default async (page, base) => {
  const team = `${base}${pre}/nfl/year/2026/team/12`;
  let res = await page.goto(team, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto ${team} failed: status ${res ? res.status() : '(no response)'}`);
  const panel = page.locator('#projected-schedule');
  if (await panel.count()) {
    await panel.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    const left = panel.locator('#projected-schedule-remaining');
    if (await left.count()) {
      await left.scrollIntoViewIfNeeded();
      await page.waitForTimeout(2000);
      await left.locator('tbody a').first().click();
      await page.waitForLoadState('networkidle', { timeout: 90_000 });
      await page.waitForTimeout(2000);
    }
  } else console.log('no Schedule panel: no season rating for the team or the flag is off');
  res = await page.goto(`${base}${pre}/nfl`, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto /nfl failed: status ${res ? res.status() : '(no response)'}`);
  if (!(await page.locator('#slate-sort').count())) { console.log('no sort row: the flag is off'); return; }
  await page.waitForTimeout(1200);
  for (const [label, sort] of [['Closest projected margin', 'margin'], ['Closest win %', 'wp'], ['Game quality', 'quality']]) {
    await Promise.all([page.waitForURL(new RegExp(`sort=${sort}`)), page.locator('#slate-sort').getByRole('link', { name: label }).click()]);
    await page.waitForTimeout(1500);
  }
  await Promise.all([page.waitForURL((u) => !u.search.includes('sort=')), page.locator('#slate-sort').getByRole('link', { name: 'Live first' }).click()]);
  await page.waitForTimeout(1200);
};
