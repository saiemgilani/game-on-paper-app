// Matchup Builder v2's site selector (ACC-2026-0296): 2025 Georgia vs 2025 Alabama at a neutral site, then at each
// team's home, with the projected score. The evidence build forces every 'preview' flag on except 'gop-plus'.
export default async (page, base) => {
  await page.goto(base + '/game/matchup?awaySeason=2025&awayTeamId=61&homeSeason=2025&homeTeamId=333', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!(await page.getByText('Projected score:').count())) throw new Error('expected the projected score');
  await page.waitForTimeout(1500);
  for (const site of ['home', 'away']) {
    const link = page.locator(`a[href*="site=${site}"]`).first();
    await link.scrollIntoViewIfNeeded();
    await Promise.all([page.waitForURL(new RegExp(`site=${site}`), { timeout: 60_000 }), link.click()]);
    await page.waitForLoadState('networkidle', { timeout: 60_000 });
    if (!(await page.locator(`a[href*="site=${site}"][aria-current="true"]`).count())) throw new Error(`expected the ${site} site selected`);
    if (!(await page.getByText('Projected score:').count())) throw new Error(`expected the projected score at the ${site} site`);
    await page.waitForTimeout(1500);
  }
};
