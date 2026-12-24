// Team compare (ACC-2026-0546): pick two teams from different seasons in the form and compare them.
const open = async (page, base, path) => {
  const res = await page.goto(base + path, { waitUntil: 'networkidle' });
  if (!res || res.status() >= 400) throw new Error(`${path}: HTTP ${res?.status()}`);
  await page.waitForTimeout(800);
};
export default async (page, base) => {
  await open(page, base, '/teams/compare');
  const form = page.locator('#team-compare-form');
  const team = form.locator('select[name="team"]'), season = form.locator('select[name="season"]');
  await team.nth(0).selectOption('61');
  await season.nth(0).selectOption('2022');
  await team.nth(1).selectOption('99');
  await season.nth(1).selectOption('2019');
  await page.waitForTimeout(600);
  await form.locator('button[type="submit"]').click();
  await page.waitForSelector('#team-compare-table');
  await page.locator('#team-compare-table').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
};
