// 'chart-embeds' (ACC-2026-0608): open the code under the win probability chart, copy it, then see the chart alone.
export default async (page, base) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(base).origin }).catch(() => {});
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  const box = page.locator('[data-chart-embed]').first();
  await box.scrollIntoViewIfNeeded();
  await box.locator('summary').click();
  const code = await box.locator('textarea').inputValue();
  if (!code.startsWith('<iframe src="https://gameonpaper.com/embed/game/401856682/win-probability"')) throw new Error(`unexpected code: ${code.slice(0, 120)}`);
  await page.waitForTimeout(1000);
  await box.locator('[data-embed-copy]').click();
  await box.locator('[data-embed-status]', { hasText: /Cop/ }).waitFor({ timeout: 5_000 });
  await page.waitForTimeout(1500);
  await page.goto(base + (await box.locator('a').getAttribute('href')), { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('canvas').first().waitFor({ state: 'visible', timeout: 15_000 });
  if (await page.locator('nav, [data-flag="data-error-report"]').count()) throw new Error('the chart page carries the site chrome');
  await page.waitForTimeout(2000);
};
