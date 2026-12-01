// TFD-5g: on the 2026 rushing board, the consistency columns (Game σ, Floor, Ceiling, Boom %, Bust %) follow
// the category's own. Scroll the table sideways to them, open Floor's help, then pick Floor and Boom % in the
// metric dropdown. The evidence build forces every 'preview' flag on, so the columns render.
export default async (page, base) => {
  await page.goto(base + '/year/2026/players/rushing', { waitUntil: 'networkidle', timeout: 90_000 });
  for (const t of ['Game σ', 'Floor', 'Ceiling', 'Boom %', 'Bust %']) {
    if ((await page.locator('th', { hasText: t }).count()) < 1) throw new Error(`no ${t} column`);
  }
  // the board scrolls sideways on a phone; bring the last column into view
  await page.locator('th', { hasText: 'Bust %' }).last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  const help = page.locator('button[aria-label="What is Floor (EPA/play)?"]').last();
  if (await help.isVisible()) {
    await help.click();
    await page.waitForTimeout(2000);
    await page.keyboard.press('Escape');
  }
  // the dropdown is a client:idle island; a change before it hydrates does nothing
  const selects = page.locator('astro-island:not([ssr]) form select');
  await selects.first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/\?sort=EPAplay_p10/, { timeout: 60_000 }), selects.nth(2).selectOption('EPAplay_p10')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
  const again = page.locator('astro-island:not([ssr]) form select');
  await again.first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/\?sort=boom_rate/, { timeout: 60_000 }), again.nth(2).selectOption('boom_rate')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
};
