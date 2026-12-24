// Roster Make-up (ACC-2026-0545): sort by returning production, then open an older season.
const open = async (page, base, path) => {
  const res = await page.goto(base + path, { waitUntil: 'networkidle' });
  if (!res || res.status() >= 400) throw new Error(`${path}: HTTP ${res?.status()}`);
  await page.waitForTimeout(800);
};
export default async (page, base) => {
  await open(page, base, '/rosters');
  await page.click('#roster-table thead a:has-text("Returning %")');
  await page.waitForSelector('#roster-table th[aria-sort="descending"]:has-text("Returning %")');
  await page.waitForTimeout(1200);
  await page.selectOption('#roster-season', { label: '2021' });
  await page.waitForSelector('h1:has-text("2021 Roster Make-up")');
  await page.waitForTimeout(1200);
};
