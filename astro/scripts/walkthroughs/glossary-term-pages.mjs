// 'glossary-term-pages' (ACC-2026-0120): from a term's entry on the glossary to its page, on to a related term, and back
// to that term's entry, first under the college header and then under the NFL's. Then from the "?" beside a college
// leaderboard column to the same kind of page.
export default async (page, base) => {
  for (const prefix of ['', '/nfl']) {
    const at = (path) => page.waitForURL((u) => u.pathname.replace(/\/$/, '') === `${prefix}${path}`);
    await page.goto(`${base}${prefix}/glossary`, { waitUntil: 'load' });
    await page.locator(`a[href$="${prefix}/glossary/expected-turnovers"]`).click();
    await at('/glossary/expected-turnovers');
    await page.waitForTimeout(1500);
    const related = await page.locator('#term-related a').count();
    if (related < 1) throw new Error('no related terms');
    await page.locator('#term-related a', { hasText: 'Turnover Luck' }).click();
    await at('/glossary/turnover-luck');
    await page.waitForTimeout(1500);
    await page.getByText('Every term in the glossary').click();
    await at('/glossary');
    if (new URL(page.url()).hash !== '#turnover-luck') throw new Error(`back at ${page.url()}`);
    await page.waitForTimeout(1500);
  }
  await page.goto(`${base}/year/2025/teams/differential`, { waitUntil: 'load', timeout: 90_000 });
  const help = page.locator('th button.metric-help-btn:visible').first();
  await help.scrollIntoViewIfNeeded();
  const popover = page.locator(`#${await help.getAttribute('popovertarget')}`);
  await help.click();
  await popover.waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(1500);
  const link = popover.locator('a[data-flag="glossary-term-pages"]');
  const term = (await link.innerText()).trim();
  await link.click();
  await page.waitForURL((u) => /^\/glossary\/[a-z0-9-]+$/.test(u.pathname));
  if ((await page.locator('h1').first().innerText()).trim() !== term) throw new Error(`${page.url()} is not the page of ${term}`);
  await page.waitForTimeout(1500);
};
