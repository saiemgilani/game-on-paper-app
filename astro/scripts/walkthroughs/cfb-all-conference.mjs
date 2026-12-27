// The all-conference teams on /honors ('cfb-all-conference'): open them from the honor menu, change the conference, then the season, then open a
// school from the counts. The table is private and lives in R2, so run this on a local build whose stores `node scripts/seed-local-stores.mjs`
// filled with the made-up one. The PR evidence build has an empty R2: naming this file in a pull request fails there.
export default async (page, base) => {
  const choose = async (menu, option) => {
    await Promise.all([page.waitForNavigation({ timeout: 90_000 }), page.locator(menu).selectOption(option)]);
    await page.waitForTimeout(1500);
  };
  const title = () => page.locator('#honors-conference-title').innerText();
  await page.goto(`${base}/honors`, { waitUntil: 'networkidle', timeout: 90_000 });
  await choose('#honors-award', { label: 'All-Conference' });
  const first = await title();
  await choose('#honors-conference', { label: 'Sun Belt' });
  if ((await title()) === first || !(await title()).includes('Sun Belt')) throw new Error('the conference did not change');
  await choose('#honors-conference-season', { label: '2023' });
  if (!(await title()).startsWith('2023 Sun Belt')) throw new Error('the season did not change');
  await page.locator('#honors-conference-schools').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/school=/, { timeout: 90_000 }), page.locator('#honors-conference-schools tbody a').first().click()]);
  await page.locator('#honors-own-conference').waitFor();
  await page.locator('#honors-credit').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
};
