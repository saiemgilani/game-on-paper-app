// The conference size rule (a conference with fewer than 7 FBS teams in a season is not ranked; the evidence build
// forces every 'preview' flag on): the Pac-12's 2025 hub says "not ranked" and why, then the ladder's Group of 6
// table marks its 2024 and 2025 seasons "not ranked".
export default async (page, base) => {
  await page.goto(base + '/conference/pac-12?season=2025', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('#conference-hub-not-ranked').count()) !== 1) throw new Error('the Pac-12 2025 hub has no not-ranked note');
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, 1400);
  await page.waitForTimeout(2000);
  await page.goto(base + '/conferences', { waitUntil: 'networkidle', timeout: 90_000 });
  // the controls are a client:idle island; a click before it hydrates does nothing
  await page.locator('astro-island:not([ssr]) canvas').waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  const group = page.getByRole('button', { name: 'Group of 6' });
  await group.click();
  if ((await group.getAttribute('aria-pressed')) !== 'true') throw new Error('the Group of 6 preset did not take');
  await page.waitForTimeout(1500);
  await page.locator('#conference-ladder-table summary').click();
  const marked = await page.locator('#conference-ladder-table td', { hasText: 'not ranked' }).count();
  if (marked !== 2) throw new Error(`expected 2 not-ranked cells (Pac-12 2024 and 2025), saw ${marked}`);
  await page.locator('#conference-ladder-table td', { hasText: 'not ranked' }).first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
};
