// Open a season team page, scroll to the Target Share tree, pick vs FBS, then Last 4 Games, then
// All Games from its select (each a navigation to ?games=), and check the subtitle names the set and
// its game count. The evidence build forces every 'preview' flag on (lighthouse-compare.mjs), so the
// clean URL renders the panel.
export default async (page, base) => {
  await page.goto(base + '/year/2025/team/333', { waitUntil: 'networkidle', timeout: 90_000 });
  const panel = page.locator('#season-target-tree-panel');
  // the flow exists to exercise this panel: a missing one is a failed recording, not a skip
  if ((await panel.count()) !== 1) throw new Error(`expected one Target Share panel, found ${await panel.count()}`);
  await panel.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  for (const [set, label] of [['nofcs', 'vs FBS: 14 games.'], ['last4', 'Last 4 Games: 4 games.'], ['all', 'All Games: 15 games.']]) {
    // each option reloads at the panel (the #fragment), not the top of the page
    const value = `?games=${set}#season-target-tree-panel`;
    await Promise.all([page.waitForURL(`**${value}`, { timeout: 90_000 }), page.locator('#season-target-tree-select').selectOption(value)]);
    await page.waitForLoadState('networkidle');
    const sub = (await page.locator('#season-target-tree-panel .panel-title p').textContent()).trim();
    if (sub !== label) throw new Error(`${value}: subtitle "${sub}", expected "${label}"`);
    await page.locator('#season-target-tree-panel svg').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
  }
};
