// 'football-game-watch' (ACC-2026-0606): /watch shows up to six games. Add a team, drop it again, then ask for a conference.
export default async (page, base) => {
  await page.goto(base + '/watch', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!(await page.locator('#watch-pick').count())) {
    console.log('game-watch: no games on the board this week');
    return;
  }
  if ((await page.locator('#watch-games section').count()) > 6) throw new Error('more than six games shown');
  await page.waitForTimeout(1500);
  const team = page.locator('select[aria-label="Add a team"]');
  await team.selectOption({ index: 1 });
  await Promise.all([page.waitForURL(/team=\d+/, { timeout: 60_000 }), page.locator('#watch-pick button', { hasText: /^Add$/ }).click()]);
  await page.waitForLoadState('networkidle');
  if ((await page.locator('#watch-games section').count()) !== 1) throw new Error('one team should show one game');
  await page.waitForTimeout(1500);
  await page.locator('#watch-teams a').first().click();
  await page.waitForFunction(() => !location.search.includes('team='), null, { timeout: 60_000 });
  const conference = page.locator('select[aria-label="Conference"]');
  if (await conference.count()) {
    await conference.selectOption({ index: 1 });
    await Promise.all([page.waitForURL(/conference=[^&]+/, { timeout: 60_000 }), page.locator('#watch-pick button', { hasText: /^Show$/ }).click()]);
    await page.waitForLoadState('networkidle');
    if (!(await page.locator('#watch-games section').count())) throw new Error('a listed conference has no game');
  }
  await page.waitForTimeout(1500);
};
