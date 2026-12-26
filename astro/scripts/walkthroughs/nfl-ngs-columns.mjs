// The NFL Next Gen Stats boards (NM-0784): sort the receiving board by targets, where players tie, hide a column and bring it
// back. Behind the 'nfl-ngs' preview flag: run it on a tree with the flags forced on.
export default async (page, base) => {
  const heads = () => page.locator('table thead th').evaluateAll((ths) => ths.filter((th) => getComputedStyle(th).display !== 'none').length);
  const menu = page.locator('[data-columns-button]');
  const res = await page.goto(base + '/nfl/year/2025/ngs/receiving', { waitUntil: 'load', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/sort=targets/, { timeout: 90_000 }), page.locator('table thead a[href*="sort=targets"]').click()]);
  await menu.waitFor({ state: 'visible', timeout: 30_000 });
  const ranks = await page.locator('table tbody tr td:first-child').allTextContents();
  if (!ranks.some((r) => r.trim().startsWith('T-'))) throw new Error('no tied rank on the targets sort');
  await menu.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(1200);
  const all = await heads();
  await menu.click();
  await page.waitForTimeout(700);
  await page.locator('[data-columns-list] .form-check:not(.d-none) input:not(:disabled) + label').nth(1).click();
  await page.waitForTimeout(900);
  if ((await heads()) !== all - 1) throw new Error('no column was hidden');
  await page.locator('[data-columns-all]').click();
  await page.waitForTimeout(900);
  await page.keyboard.press('Escape');
  if ((await heads()) !== all) throw new Error('Show all left a column hidden');
  await page.waitForTimeout(700);
};
