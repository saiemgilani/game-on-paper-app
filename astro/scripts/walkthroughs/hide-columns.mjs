// The leaderboards' column menu ('hide-columns', ACC-2026-0454): hide two columns, reload to see them stay hidden, print
// without them, then hide all but one and bring everything back. The menu is a Bootstrap dropdown, so Escape closes it.
const HEADS = 'table thead tr:last-child th';
export default async (page, base) => {
  const heads = () => page.locator(HEADS).evaluateAll((ths) => ths.filter((th) => getComputedStyle(th).display !== 'none').map((th) => th.textContent.trim()));
  const menu = page.locator('[data-columns-button]');
  const box = (n) => page.locator('[data-columns-list] .form-check:not(.d-none) input:not(:disabled) + label').nth(n);
  await page.goto(base + '/nfl/year/2025/players/passing', { waitUntil: 'load', timeout: 90_000 });
  await menu.waitFor({ state: 'visible', timeout: 30_000 });
  await menu.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(1000);
  const all = (await heads()).length;
  await menu.click();
  await page.waitForTimeout(700);
  await box(0).click();
  await page.waitForTimeout(700);
  await box(1).click();
  await page.waitForTimeout(700);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);
  if (!new URL(page.url()).searchParams.get('hide')) throw new Error('the link does not carry the hidden columns');
  if ((await heads()).length !== all - 2) throw new Error('two columns were not hidden');
  // back to the page's own address: the browser remembers the choice
  await page.goto(base + '/nfl/year/2025/players/passing', { waitUntil: 'load', timeout: 90_000 });
  await menu.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  if ((await heads()).length !== all - 2) throw new Error('the choice was not remembered');
  await page.waitForTimeout(1000);
  const kept = await page.locator(HEADS).evaluateAll((ths) => ths.map((th) => getComputedStyle(th).display === 'none'));
  await page.emulateMedia({ media: 'print' });
  await page.waitForTimeout(1200);
  const printed = await page.locator(HEADS).evaluateAll((ths) => ths.map((th) => getComputedStyle(th).display === 'none'));
  if (kept.some((gone, i) => gone && !printed[i])) throw new Error('a hidden column came back in print');
  if (await menu.isVisible()) throw new Error('the menu prints');
  await page.emulateMedia({ media: 'screen' });
  await menu.click();
  await page.waitForTimeout(500);
  await page.locator('[data-columns-none]').click();
  await page.waitForTimeout(900);
  await box(5).click();
  await page.waitForTimeout(1200);
  await page.locator('[data-columns-all]').click();
  await page.waitForTimeout(900);
  await page.keyboard.press('Escape');
  if ((await heads()).length !== all) throw new Error('Show all left a column hidden');
  await page.waitForTimeout(800);
};
