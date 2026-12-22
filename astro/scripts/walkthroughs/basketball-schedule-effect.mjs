// Schedule effect (B1.3): a college team's Adj. EM split into raw margin, schedule and home court, its "?" definition, then the
// every-game table opened, men then women. The evidence build forces every 'preview' flag on. Until sdv-db serves
// team_adjustment_ledger the page has no such section: the clip then shows the season block, and the log says so.
const PAGES = ['/mbb/team/150?season=2025', '/wbb/team/2579?season=2025'];
export default async (page, base) => {
  for (const path of PAGES) {
    await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    const section = page.locator('#schedule-effect');
    if (!(await section.count())) {
      console.log(`${path}: no Schedule effect section (team_adjustment_ledger is not served yet)`);
      await page.locator('#season').scrollIntoViewIfNeeded();
      await page.waitForTimeout(2000);
      continue;
    }
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2500);
    await section.locator('button[popovertarget]').click();
    await page.waitForTimeout(2500);
    await page.keyboard.press('Escape');
    await section.locator('summary').click();
    const rows = section.locator('#schedule-effect-games tbody tr');
    if (!(await rows.first().isVisible())) throw new Error(`${path}: the game table did not open`);
    await page.waitForTimeout(1500);
    await rows.last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
  }
};
