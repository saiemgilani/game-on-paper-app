// Weekly tendencies ('football-weekly-tendencies'), college and the NFL, 2025, a finished season: pass rate by week, one conference, defenses, then one
// team's games with every stat
export default async (page, base) => {
  for (const [league, team] of [['', 'Alabama'], ['/nfl', 'Seattle Seahawks']]) {
    await page.goto(`${base}${league}/tendencies?season=2025`, { waitUntil: 'networkidle', timeout: 90_000 });
    await page.waitForTimeout(1200);
    const pick = async (id, label) => {
      const from = page.url();
      await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), page.locator(id).selectOption({ label })]);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(1200);
    };
    const all = await page.locator('#tendencies-table tbody tr').count();
    await pick('#tendencies-stat', 'Pass Rate');
    if (league === '') {
      await pick('#tendencies-conference', 'SEC');
      if ((await page.locator('#tendencies-table tbody tr').count()) >= all) throw new Error('a conference should be fewer teams');
    }
    await pick('#tendencies-side', 'Defense');
    await pick('#tendencies-team', team);
    if ((await page.locator('#tendencies-games tbody tr').count()) < 12) throw new Error(`${team} should have a season of games`);
    await page.locator('#tendencies-games').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
  }
};
