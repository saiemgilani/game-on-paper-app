// A quarterback's season page: his score, the running value and the similar seasons, then his career by season.
export default async (page, base) => {
  await page.goto(base + '/players/4433971?season=2024', { waitUntil: 'networkidle', timeout: 90_000 });
  for (const id of ['player-score', 'running-value', 'similar-seasons']) {
    const panel = page.locator(`#${id}`);
    if (await panel.count()) await panel.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
  }
  await page.goto(base + '/players/4433971', { waitUntil: 'networkidle', timeout: 90_000 });
  const career = page.locator('#player-career');
  if (await career.count()) await career.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
};
