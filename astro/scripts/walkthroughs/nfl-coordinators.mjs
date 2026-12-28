// NFL coordinators: this season's offenses, last season's defenses by improvement, one coordinator's seasons ('nfl-coordinators').
// Until nfl.coordinator_seasons is loaded the page is its 503 notice, and the clip shows that.
export default async (page, base) => {
    const response = await page.goto(`${base}/nfl/coordinators`);
    await page.locator('#coordinators-table, #coordinators-unavailable').first().waitFor();
    await page.waitForTimeout(1200);
    if (await page.locator('#coordinators-unavailable').count()) {
        if (response?.status() !== 503 || response.headers()['retry-after'] !== '60'
            || await page.locator('#coordinators-table').count()) {
            throw new Error('Expected the coordinator outage notice without rankings and a 60-second retry');
        }
        return;
    }
    if (!response?.ok()) throw new Error('Coordinator rankings have an unsuccessful response');
    await Promise.all([page.waitForURL(/side=defense/), page.locator('#coordinators-side').selectOption({ label: 'Defensive Coordinators' })]);
    await page.locator('#coordinators-table').waitFor();
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/season=2025/), page.locator('#coordinators-season').selectOption({ label: '2025' })]);
    await page.locator('#coordinators-table').waitFor();
    await Promise.all([page.waitForURL(/sort=change/), page.locator('#coordinators-sort').selectOption({ label: 'Most improved' })]);
    await page.locator('#coordinators-table').waitFor();
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(/coach=/), page.locator('#coordinators-table a[href*="coach="]').first().click()]);
    await page.locator('#coordinators-coach').waitFor();
    await page.waitForTimeout(1500);
};
