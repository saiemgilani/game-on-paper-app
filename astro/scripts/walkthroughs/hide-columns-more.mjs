// The column menu on pages that aren't leaderboards ('hide-columns-more', ACC-2026-0454): hide a column on Best Games, then
// on the NFL team index, and bring it back. The column a page is ranked by can't be hidden. Behind a preview flag: run it on
// a tree with the flags forced on.
export default async (page, base) => {
  const menu = page.locator('[data-columns-button]');
  const free = page.locator('[data-columns-list] .form-check:not(.d-none) input:not(:disabled) + label');
  const heads = () => page.locator('table').first().locator('thead tr:last-child th').evaluateAll((ths) => ths.filter((th) => getComputedStyle(th).display !== 'none').length);
  const hideOne = async (path) => {
    const res = await page.goto(base + path, { waitUntil: 'load', timeout: 90_000 });
    if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
    await menu.waitFor({ state: 'visible', timeout: 30_000 });
    await menu.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(1000);
    const all = await heads();
    await menu.click();
    await page.waitForTimeout(700);
    await free.first().click();
    await page.waitForTimeout(900);
    if ((await heads()) !== all - 1) throw new Error(`no column was hidden on ${path}`);
    await page.locator('[data-columns-all]').click();
    await page.waitForTimeout(900);
    await page.keyboard.press('Escape');
    if ((await heads()) !== all) throw new Error(`Show all left a column hidden on ${path}`);
    await page.waitForTimeout(700);
  };
  await hideOne('/nfl/best-games?season=2025');
  await hideOne('/nfl/teams');
};
