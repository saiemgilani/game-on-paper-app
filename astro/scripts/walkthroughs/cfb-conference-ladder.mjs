// The conference ladder (CFBE-6, the 'cfb-conference-ladder' flag; the evidence build forces every 'preview' flag on):
// open /conferences, hover the chart's last season, switch to the Group of 6 preset, then rank by Def Adj EPA/Play, and
// open the "Every season" table.
export default async (page, base) => {
  await page.goto(base + '/conferences', { waitUntil: 'networkidle', timeout: 90_000 });
  // the controls are a client:idle island; a click before it hydrates does nothing
  await page.locator('astro-island:not([ssr]) canvas').waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('the ladder has no canvas');
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.3);
  await page.waitForTimeout(2000);
  const group = page.getByRole('button', { name: 'Group of 6' });
  await group.click();
  if ((await group.getAttribute('aria-pressed')) !== 'true') throw new Error('the Group of 6 preset did not take');
  await page.waitForTimeout(2000);
  await page.locator('#conference-ladder-metric').selectOption('adj_def_epa');
  await page.waitForTimeout(2000);
  await page.locator('#conference-ladder-table summary').click();
  if ((await page.locator('#conference-ladder-table th', { hasText: 'Mountain West' }).count()) < 1) throw new Error('the Group of 6 table has no Mountain West column');
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(2000);
  await page.mouse.wheel(0, -900);
  await page.waitForTimeout(1000);
};
