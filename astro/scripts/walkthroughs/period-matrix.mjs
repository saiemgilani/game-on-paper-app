// Team Stats by period (G1, G30): on a college final, open the pop-out from the button above the Binion box, scroll its
// table, close it, then arrive by its link. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('astro-island:not([ssr]) #span-stats').waitFor({ state: 'attached', timeout: 30_000 });
  const open = page.locator('[data-period-matrix-open]:visible');
  const matrix = page.locator('#period-matrix');
  await open.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(1500);
  await open.click();
  if (!(await matrix.isVisible())) throw new Error('the button did not open the pop-out');
  const rows = await matrix.locator('tbody tr').count();
  if (rows < 12) throw new Error(`the matrix has ${rows} rows`);
  await page.waitForTimeout(2500);
  await matrix.locator('.table-responsive').evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' }));
  await page.waitForTimeout(2000);
  await matrix.locator('[data-period-matrix-close]').click();
  if (await matrix.isVisible()) throw new Error('the pop-out did not close');
  if (!(await open.isVisible())) throw new Error('the page behind the pop-out moved');
  await page.waitForTimeout(1000);
  await page.goto(base + '/game/401856682#period-matrix');
  await page.reload({ waitUntil: 'networkidle', timeout: 90_000 });
  if (!(await matrix.isVisible())) throw new Error('the link did not open the pop-out');
  await page.waitForTimeout(1500);
  await page.keyboard.press('Escape');
  // the dialog's close event, which clears the address, comes just after the key press
  await page.waitForURL((u) => u.hash !== '#period-matrix', { timeout: 5_000 }).catch(() => { throw new Error('the address kept the closed pop-out'); });
  await page.waitForTimeout(1000);
};
