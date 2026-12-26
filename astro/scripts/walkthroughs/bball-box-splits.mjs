// The player box by period and without garbage time (ACC-2026-0227), behind 'bball-box-splits': on a final with garbage time, pick the
// first quarter, then "Garbage time out", then the whole game again. Pass WALKTHROUGH_COOKIE (see README.md) or run
// against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/game/401909279', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  const pick = async (label, url) => {
    await page.waitForSelector('#box-split', { timeout: 30_000 });
    await page.locator('#box-splits').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.selectOption('#box-split', { label })]);
  };
  await pick('1st Quarter', /period=1/);
  await page.waitForSelector('#box-home-split', { timeout: 30_000 });
  await pick('Garbage time out', /garbage=out/);
  await page.waitForSelector('#box-splits-out', { timeout: 30_000 });
  await pick('Whole game', (u) => !u.search);
  await page.locator('#box-splits').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
};
