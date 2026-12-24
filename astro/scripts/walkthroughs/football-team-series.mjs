// All-time series (ACC-2026-0547): pick two teams and read the meetings.
const open = async (page, base, path) => {
  const res = await page.goto(base + path, { waitUntil: 'networkidle' });
  if (!res || res.status() >= 400) throw new Error(`${path}: HTTP ${res?.status()}`);
  await page.waitForTimeout(800);
};
export default async (page, base) => {
  await open(page, base, '/series');
  await page.locator('#team-series-form select[name="team"]').selectOption('61');
  await page.locator('#team-series-form select[name="vs"]').selectOption('333');
  await page.locator('#team-series-form button[type="submit"]').click();
  await page.waitForSelector('#team-series-lead');
  await page.waitForTimeout(1200);
  await page.locator('#series-table').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
};
