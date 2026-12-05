// 'image-fallback' (ACC-2026-0153): every other ESPN team-logo or headshot URL the page requests is made to fail (each
// URL is fetched once, so on a game page one team's logo fails everywhere and the other loads), and the clip shows the
// grey shield and silhouette standing in at each image's own size. Fixed routes, so no live slate is needed.
export default async (page, base) => {
  let n = 0;
  await page.route(/a\.espncdn\.com\/.*\/(teamlogos|headshots)\//, (route) => (n++ % 2 ? route.continue() : route.abort()));
  for (const path of ['/year/2026/type/3/week/1', '/game/401856682']) {
    await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    await page.waitForTimeout(1500);
    if ((await page.locator('img[data-fallback-shown]').count()) < 1) throw new Error(`no fallback art on ${path}`);
    await page.mouse.wheel(0, 1200);
    await page.waitForTimeout(2000);
    await page.mouse.wheel(0, -1200);
    await page.waitForTimeout(1000);
  }
};
