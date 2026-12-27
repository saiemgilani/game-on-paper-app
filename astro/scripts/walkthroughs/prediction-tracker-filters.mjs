// The prediction tracker's Games filters ('prediction-tracker', ACC-2026-0659): one team, then a day.
export default async (page, base) => {
  await page.goto(`${base}/predictions`, { waitUntil: 'networkidle', timeout: 90_000 });
  const form = page.locator('#prediction-filter');
  // a build without the season's records has no games to filter
  if (!(await form.count())) { await page.waitForTimeout(1500); return; }
  for (const name of ['team', 'date']) {
    const select = form.locator(`select[name=${name}]`);
    await select.scrollIntoViewIfNeeded();
    await select.selectOption({ index: 1 });
    await Promise.all([page.waitForURL(new RegExp(`${name}=[^&#]`)), form.locator('button[type=submit]').click()]);
    await page.waitForTimeout(1500);
    if (!(await page.locator('#prediction-games, #prediction-games-none').count())) throw new Error(`${name}: no games and no message`);
  }
};
