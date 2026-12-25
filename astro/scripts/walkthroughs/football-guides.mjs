// Guides ('guides'). The evidence build forces every 'preview' flag on. The four college guides in turn by their own links, then
// the NFL's playoff guide. Throws when a guide is missing its heading or a formation its eleven players.
export default async (page, base) => {
  const main = page.locator('[data-flag="guides"]');
  const scroll = async () => {
    for (let y = 0; y < 4; y++) { await page.mouse.wheel(0, 500); await page.waitForTimeout(350); }
  };
  await page.goto(`${base}/guides`, { waitUntil: 'load', timeout: 90_000 });
  for (const [slug, link] of [['rules', 'Rules'], ['positions', 'Positions'], ['formations', 'Formations'], ['playoff', 'The Playoff']]) {
    await Promise.all([page.waitForURL(`${base}/guides/${slug}`, { timeout: 90_000 }), main.getByRole('link', { name: link, exact: true }).first().click()]);
    await main.locator('h1').waitFor();
    if (slug === 'formations') {
      const players = await main.locator('svg').evaluateAll((all) => all.map((s) => s.querySelectorAll('circle').length));
      if (!players.length || players.some((n) => n !== 11)) throw new Error(`players drawn in each formation: ${players}`);
    }
    await scroll();
  }
  await page.goto(`${base}/nfl/guides/playoff`, { waitUntil: 'load', timeout: 90_000 });
  await main.locator('h1').waitFor();
  await scroll();
};
