// 'bball-scatter-extras' (the evidence build forces every 'preview' flag on): the basketball scatter's chart-builder
// extras. Pick new axes, check the title, the summary and the URL follow them, then reopen the shared URL and check
// the same axes come back.
export default async (page, base) => {
  await page.goto(base + '/nba/scatter', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForSelector('#nba-scatter-title', { state: 'visible', timeout: 20_000 });
  const y = page.locator('select[name="y"]');
  const x = page.locator('select[name="x"]');
  const ys = await y.locator('option').evaluateAll((os) => os.map((o) => o.value));
  const [ay, ax] = [ys.includes('usgPct') ? 'usgPct' : ys[1], ys.includes('tsPct') ? 'tsPct' : ys[2]];
  await y.selectOption(ay);
  await page.waitForTimeout(600);
  await x.selectOption(ax);
  // bounded waits on the state itself, not a fixed sleep: the URL, then the title and summary naming both axes
  await page.waitForFunction(([wx, wy]) => { const q = new URL(location.href).searchParams; return q.get('x') === wx && q.get('y') === wy; }, [ax, ay], { timeout: 15_000 });
  const url = new URL(page.url());
  const [lx, ly] = [await x.locator('option:checked').textContent(), await y.locator('option:checked').textContent()];
  await page.waitForFunction(([tx, ty]) => document.querySelector('#nba-scatter-title')?.textContent?.startsWith(`${ty} vs ${tx}`), [lx, ly], { timeout: 15_000 });
  const summary = (await page.locator('#nba-scatter-summary').textContent()) ?? '';
  if (!summary.includes(`Median ${lx}:`) || !summary.includes(`Median ${ly}:`)) throw new Error(`summary does not follow the axes: ${summary}`);
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(1500);
  await page.goto(url.href, { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForFunction(([wx, wy]) => document.querySelector('select[name="x"]')?.value === wx && document.querySelector('select[name="y"]')?.value === wy, [ax, ay], { timeout: 15_000 });
  await page.waitForTimeout(1500);
};
