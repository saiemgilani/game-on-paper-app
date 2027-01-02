// The college hot seat ('cfb-coach-hot-seat'): this season's coaches with every part of their score, then 2024, a finished season that says who was gone
export default async (page, base) => {
  await page.goto(base + '/head-coaches/hot-seat', { waitUntil: 'networkidle', timeout: 90_000 });
  const table = page.locator('#coach-seat-table');
  await page.waitForTimeout(1500);
  // the four parts add up to the score, to a tenth of a point a part
  const points = (await table.locator('tbody tr').first().locator('td').allInnerTexts()).slice(2, 7).map((t) => Number(t.replace('\u2212', '-')));
  if (Math.abs(points[0] - points.slice(1).reduce((a, b) => a + b, 0)) > 0.25) throw new Error(`the parts do not add up: ${points}`);
  await page.locator('#coach-seat-season').selectOption({ label: '2024' });
  await page.waitForURL(/season=2024/, { timeout: 90_000 });
  await page.waitForLoadState('networkidle');
  if (!(await table.getByText('Gone', { exact: true }).count())) throw new Error('a finished season should say who was gone');
  await page.locator('#coach-seat-note').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
};
