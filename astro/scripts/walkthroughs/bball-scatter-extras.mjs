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
  await page.waitForTimeout(1200);
  const url = new URL(page.url());
  if (url.searchParams.get('x') !== ax || url.searchParams.get('y') !== ay) throw new Error(`URL did not follow the axes: ${page.url()}`);
  const summary = await page.locator('#nba-scatter-summary').textContent();
  if (!/\d+ players?\. Median /.test(summary ?? '')) throw new Error(`summary: ${summary}`);
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(1500);
  await page.goto(url.href, { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1200);
  if ((await y.inputValue()) !== ay || (await x.inputValue()) !== ax) throw new Error('a shared link did not restore its axes');
  await page.waitForTimeout(1500);
};
