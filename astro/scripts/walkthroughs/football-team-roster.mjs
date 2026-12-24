// College roster and depth (ACC-2026-0558): read the order at two positions, then an older season.
const open = async (page, base, path) => {
  const res = await page.goto(base + path, { waitUntil: 'networkidle' });
  if (!res || res.status() >= 400) throw new Error(`${path}: HTTP ${res?.status()}`);
  await page.waitForTimeout(800);
};
export default async (page, base) => {
  await open(page, base, '/team/61/roster');
  await page.locator('#depth-wr').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  await page.selectOption('#depth-season', { label: '2025' });
  await page.waitForSelector('h1:has-text("2025")');
  await page.waitForTimeout(1200);
};
