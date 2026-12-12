// Basketball Season Search ('bball-season-search'; the evidence build forces every 'preview' flag on): open the empty WBB
// form, ask for >= 700 points, submit, and land on a table whose every row clears it; then add an assists threshold.
export default async (page, base) => {
  await page.goto(base + '/wbb/search/seasons', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('table tbody tr').count()) !== 0) throw new Error('the empty form rendered results');
  await page.fill('#ss-pts', '700');
  await page.waitForTimeout(800);
  await Promise.all([page.waitForURL(/pts=700/, { timeout: 60_000 }), page.click('#season-search button[type="submit"]')]);
  await page.waitForLoadState('networkidle');
  const pts = await page.locator('table tbody tr td[data-stat="pts"]').allTextContents();
  if (!pts.length) throw new Error('no results for the example query');
  if (pts.some((p) => Number(p.replace(/,/g, '')) < 700)) throw new Error(`a row under the threshold: ${pts.join(' ')}`);
  await page.waitForTimeout(2000);
  await page.mouse.wheel(0, 800);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -800);
  await page.fill('#ss-ast', '150');
  await Promise.all([page.waitForURL(/ast=150/, { timeout: 60_000 }), page.click('#season-search button[type="submit"]')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
};
