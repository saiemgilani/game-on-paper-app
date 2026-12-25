// The head coach boards sorted both ways ('coach-sort-dir', ACC-2026-0627): the fourth down board by "Went When Told Kick",
// which opens highest first, a second click that turns it round, and the same on an NBA board. The heading's aria-sort, the
// arrow and the first row say which way it runs. Behind preview flags: run it on a tree with the flags forced on.
export default async (page, base) => {
  const heading = page.locator('table thead th[aria-sort]');
  const go = async (path) => {
    const res = await page.goto(base + path, { waitUntil: 'load', timeout: 90_000 });
    if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
    await heading.waitFor({ state: 'visible', timeout: 30_000 });
    await heading.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }));
    await page.waitForTimeout(1200);
  };
  const runs = async (way) => {
    const now = await heading.getAttribute('aria-sort');
    if (now !== way) throw new Error(`${page.url()} is sorted ${now}, not ${way}`);
  };
  const top = () => page.locator('table tbody tr').first().innerText();
  const turn = async (way) => {
    const [before, from] = [await top(), page.url()];
    await heading.locator('a').click();
    await page.waitForURL((url) => url.href !== from, { waitUntil: 'load' });
    await runs(way);
    if ((await top()) === before) throw new Error(`the first row did not change on ${page.url()}`);
    await heading.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }));
    await page.waitForTimeout(1500);
  };
  await go('/nfl/coaches/fourth-downs?sort=go_rate_when_model_says_kick');
  await runs('descending');
  await turn('ascending');
  await turn('descending');
  await go('/nba/coaches?sort=def_rtg');
  await runs('ascending');
  await turn('descending');
};
