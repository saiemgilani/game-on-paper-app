// The trade builder (ACC-2026-0426), behind 'bball-trade-builder': from the Celtics and the Lakers, send each side's busiest player, undo one,
// then start over. Pass WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/teams/trade?team=BOS&with=LAL', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  const click = async (selector, url) => {
    await page.waitForSelector(selector, { timeout: 30_000 });
    await page.waitForTimeout(1000);
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.locator(selector).first().click()]);
  };
  await click('[data-roster]:nth-of-type(1) tbody td a', /send=/);
  await click('[data-roster]:nth-of-type(2) tbody td a', /get=/);
  await page.locator('#trade-builder-result').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  await click('#trade-builder-reset', (u) => !u.searchParams.has('send'));
  await page.waitForSelector('#trade-builder-empty', { timeout: 30_000 });
  await page.waitForTimeout(1000);
};
