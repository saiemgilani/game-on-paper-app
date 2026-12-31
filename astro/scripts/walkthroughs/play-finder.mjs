// Play Finder ('play-finder', ACC-2026-0373 step 6), a Pro page. The evidence build has no signed-in subscriber, so there this
// records what anyone else gets: the plans page. In a browser signed in to a Pro plan it runs the search: Georgia's 2025
// season from the form, then third down in the red zone, then the play's game.
export default async (page, base) => {
  await page.goto(base + '/pro/plays', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!(await page.locator('#play-finder-form').count())) {
    if (new URL(page.url()).pathname !== '/pricing') throw new Error(`expected the finder or the plans page, got ${page.url()}`);
    await page.waitForTimeout(2000);
    return;
  }
  const search = async (url) => {
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.locator('#play-finder-form button[type=submit]').click()]);
    await page.waitForLoadState('networkidle', { timeout: 60_000 });
    if (!(await page.locator('#play-finder-table tbody tr').count())) throw new Error(`no plays at ${page.url()}`);
    await page.waitForTimeout(1500);
  };
  await page.locator('#play-finder-team').selectOption('61');
  await page.locator('#play-finder-season').selectOption('2025');
  await search(/team=61/);
  await page.locator('#play-finder-down').selectOption('3');
  await page.locator('#play-finder-spot').selectOption({ label: 'Red zone' });
  await search(/down=3/);
  await Promise.all([page.waitForURL(/\/game\/\d+/, { timeout: 90_000 }), page.locator('#play-finder-table tbody tr a').first().click()]);
  await page.waitForTimeout(2000);
};
