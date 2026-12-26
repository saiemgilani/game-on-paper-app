// 'glossary-term-pages' (ACC-2026-0120): from a term's entry on the glossary to its page, on to a related term, and back
// to that term's entry, first under the college header and then under the NFL's.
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
};
