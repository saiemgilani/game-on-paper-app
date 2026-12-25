// The game page over part of a game ('game-span-filter', ACC-2026-0275): the bar under the section nav, the 3rd quarter
// (team stats, the shaded chart and the play lists follow), a clock range, then the full game again. College and NFL.
// Behind a preview flag: run it on a tree with the flag forced on.
export default async (page, base) => {
  const bar = page.locator('[data-span-bar]');
  const note = bar.locator('[data-span-note]');
  const see = async (locator) => {
    await locator.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(1300);
  };
  const follow = async (act, span) => {
    await Promise.all([page.waitForURL((url) => url.searchParams.get('span') === span, { waitUntil: 'load' }), act()]);
    await bar.waitFor({ state: 'visible', timeout: 30_000 });
    await see(bar);
  };
  for (const path of ['/game/401856682', '/nfl/game/401873079']) {
    const res = await page.goto(base + path, { waitUntil: 'load', timeout: 90_000 });
    if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
    await see(bar);
    await follow(() => bar.getByRole('link', { name: 'Q3', exact: true }).click(), 'q3');
    if (!(await note.innerText()).startsWith('3rd quarter only')) throw new Error(`the bar on ${page.url()} does not name the quarter`);
    await see(page.locator('#team-stats-panel'));
    await see(bar);
    if (!(await page.locator('#span-from').isVisible())) await bar.locator('summary').click();
    await page.selectOption('#span-from', '2700');
    await page.selectOption('#span-to', '1200');
    await follow(() => bar.getByRole('button').click(), '2700-1200');
    if (!(await note.innerText()).includes('team and player stats too')) throw new Error('a clock range does not say what stays the full game');
    await follow(() => bar.getByRole('link', { name: 'Game', exact: true }).click(), null);
  }
};
