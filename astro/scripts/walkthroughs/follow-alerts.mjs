// Alerts for a followed team or player ('follow-alerts'), as a reader without Plus sees them: the control on a team page and on a
// player page opens and says the alerts come with Plus. Nothing is followed or sent. Throws when that line doesn't show.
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
