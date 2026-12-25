// Alerts for a followed team or player ('follow-alerts'), as a reader without Plus sees them: the control on a team page and on a
// player page opens and says the alerts come with Plus. Nothing is followed or sent. Throws when that line doesn't show.
// Needs a build with 'follow-alerts', 'gop-plus', 'web-push' and 'pwa' all on (alertsLive). The PR evidence build leaves
// 'gop-plus' at preview, so the control isn't on the page there: run this on a local build, not on a PR's walkthrough line.
export default async (page, base) => {
  for (const path of ['/team/61', '/nba/players/1629029?season=2026']) {
    await page.goto(base + path, { waitUntil: 'load', timeout: 90_000 });
    const alerts = page.locator('details[data-alerts]');
    await alerts.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await alerts.locator('summary').click();
    await alerts.locator('[data-alerts-plus]').waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForTimeout(1500);
  }
};
