// The NFL's Schedule panel and scoreboard sorts (ACC-2026-0361): Kansas City 2026's Schedule panel (the games still to
// play, then one game's pregame page), then /nfl in its live-first order, each sort from the #slate-sort row and back to
// live first. Behind 'nfl-projected-schedule' and 'nfl-slate-sorts' (both 'preview'): pass WALKTHROUGH_COOKIE (see
// README.md) or run against a tree with the flags forced on. A panel or row the page does not draw is skipped, and the
// flow says so.
const pre = process.env.WALKTHROUGH_COOKIE ? '/preview' : '';
// One deadline for the whole flow (CLAUDE.md: a steps module runs under ~60 s): every navigation waits only for what
// is left of it, so a slow route fails the flow instead of stretching it.
const BUDGET_MS = 60_000;
export default async (page, base) => {
  const end = Date.now() + BUDGET_MS;
  const left = () => { const ms = end - Date.now(); if (ms < 1000) throw new Error('nfl-schedule-slate: over its 60 s budget'); return ms; };
  const team = `${base}${pre}/nfl/year/2026/team/12`;
  let res = await page.goto(team, { waitUntil: 'networkidle', timeout: left() });
  if (!res || !res.ok()) throw new Error(`goto ${team} failed: status ${res ? res.status() : '(no response)'}`);
  const panel = page.locator('#projected-schedule');
  if (await panel.count()) {
    await panel.scrollIntoViewIfNeeded({ timeout: left() });
    await page.waitForTimeout(1500);
    const remaining = panel.locator('#projected-schedule-remaining');
    if (await remaining.count()) {
      await remaining.scrollIntoViewIfNeeded({ timeout: left() });
      await page.waitForTimeout(2000);
      await remaining.locator('tbody a').first().click({ timeout: left() });
      await page.waitForLoadState('networkidle', { timeout: left() });
      await page.waitForTimeout(2000);
    }
  } else console.log('no Schedule panel: no season rating for the team or the flag is off');
  res = await page.goto(`${base}${pre}/nfl`, { waitUntil: 'networkidle', timeout: left() });
  if (!res || !res.ok()) throw new Error(`goto /nfl failed: status ${res ? res.status() : '(no response)'}`);
  if (!(await page.locator('#slate-sort').count())) { console.log('no sort row: the flag is off'); return; }
  await page.waitForTimeout(1200);
  for (const [label, sort] of [['Closest projected margin', 'margin'], ['Closest win %', 'wp'], ['Game quality', 'quality']]) {
    await Promise.all([page.waitForURL(new RegExp(`sort=${sort}`), { timeout: left() }), page.locator('#slate-sort').getByRole('link', { name: label }).click()]);
    await page.waitForTimeout(1500);
  }
  await Promise.all([page.waitForURL((u) => !u.search.includes('sort='), { timeout: left() }), page.locator('#slate-sort').getByRole('link', { name: 'Live first' }).click()]);
  await page.waitForTimeout(1200);
};
