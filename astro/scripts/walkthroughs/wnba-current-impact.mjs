// Open an Aces player's WNBA page (A'ja Wilson), follow "On this page" to the Impact table and hover its Season impact
// and Current impact rows (NM-0407) for their definitions and priors; the caption carries Current impact's date. The page
// is behind the 'wnba' preview flag ('wnba-current-impact' is 'on' since NM-0434, 2026-12-13): pass the preview cookie the
// walkthrough runner supports (WALKTHROUGH_COOKIE), or run against a tree with 'wnba' forced on.
const PATH = '/wnba/players/1628932?season=2026';

export default async (page, base) => {
  const res = await page.goto(base + PATH, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto ${PATH} failed: status ${res ? res.status() : '(no response)'}`);
  const link = page.locator('a[href="#impact"]');
  if ((await link.count()) !== 1) throw new Error(`${PATH}: expected one "Impact" link (is the preview cookie set?)`);
  // before the WNBA releases load there is no Current impact row: the walkthrough shows the table and hovers what is there
  if ((await page.locator('#impact-current_impact').count()) !== 1) console.warn(`${PATH}: no Current impact row yet (releases not loaded)`);
  await page.waitForTimeout(1000);
  await link.click();
  const table = page.locator('#impact-table');
  if ((await table.count()) === 0) {
    // no impact rows yet (#impact-empty): show the section and stop
    await page.locator('#impact').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    return;
  }
  await table.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  for (const row of ['#impact-reml_rapm abbr', '#impact-current_impact abbr']) {
    const cell = table.locator(row);
    if ((await cell.count()) === 1) {
      await cell.hover();
      await page.waitForTimeout(1500);
    }
  }
  await page.locator('#value, #ranks').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
};
