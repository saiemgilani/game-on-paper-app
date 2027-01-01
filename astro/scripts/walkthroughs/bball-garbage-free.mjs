// Splits without garbage time ('bball-garbage-free'; the evidence build forces every 'preview' flag on): the NBA's teams, sorted by how much garbage
// time they play, then a team's page, which opens with it left out of Lineups and On/Off, and back to every possession.
export default async (page, base) => {
  await page.goto(base + '/nba/teams/garbage-time', { waitUntil: 'networkidle', timeout: 90_000 });
  // a season whose possessions are not built yet shows the note: look at the one before
  if (await page.locator('#garbage-none').count()) {
    const before = (await page.locator('#garbage-season option').nth(1).textContent()).trim();
    await Promise.all([page.waitForURL(/season=/, { timeout: 60_000 }), page.selectOption('#garbage-season', { label: before })]);
    await page.waitForLoadState('networkidle');
  }
  const teams = await page.locator('#garbage-teams-table tbody tr').count();
  if (teams !== 30) throw new Error(`${teams} teams, not 30`);
  await page.waitForTimeout(1500);
  // on a phone the heading sits past the table's edge
  const share = page.locator('#garbage-teams-table thead a', { hasText: 'Garbage' });
  await share.scrollIntoViewIfNeeded();
  await Promise.all([page.waitForURL(/sort=share/, { timeout: 60_000 }), share.click()]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/\/nba\/team\/\d+\?.*garbage=out/, { timeout: 60_000 }), page.locator('#garbage-teams-table tbody a').first().click()]);
  await page.waitForLoadState('networkidle');
  await page.locator('#on-off-garbage').scrollIntoViewIfNeeded();
  if (!(await page.locator('#on-off-garbage').textContent()).includes('left out')) throw new Error('the page opened with garbage time in');
  if (!(await page.locator('#on-off table, #on-off-garbage-empty').count())) throw new Error('neither a table nor the empty note rendered');
  await page.waitForTimeout(2000);
  await Promise.all([page.waitForURL((u) => !u.search.includes('garbage'), { timeout: 60_000 }), page.locator('#on-off-garbage a').click()]);
  await page.waitForLoadState('networkidle');
  if (!(await page.locator('#on-off-garbage').textContent()).includes('counts')) throw new Error('garbage time did not come back');
  await page.waitForTimeout(2000);
};
