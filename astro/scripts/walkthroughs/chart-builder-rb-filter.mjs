// Chart Builder player mode, ACC-2026-0377: rushing narrowed to RBs names only RBs on the chart (the first render's
// name labels used to keep drawing, so QBs were named at RB marks), and a table header sort redraws the chart in the
// table's order, so focusing a name shows that player's tooltip.
export default async (page, base) => {
  await page.goto(base + '/charts/builder?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1200);
  await page.selectOption('#builder-entity', 'player');
  await page.selectOption('#builder-category', 'rushing');
  await page.waitForTimeout(600);
  // 'gop-plus' on for this run (the select reads "Players (Plus)"): without an entitlement, Plot lands on the Plus card
  if (/\(Plus\)/.test(await page.locator('#builder-entity option[value="player"]').innerText())) {
    await Promise.all([page.waitForURL(/\/pricing/, { timeout: 90_000 }), page.click('#plot-chart')]);
    return;
  }
  await Promise.all([page.waitForURL(/entity=player/, { timeout: 90_000 }), page.click('#plot-chart')]);
  await page.waitForLoadState('networkidle', { timeout: 90_000 });
  await page.waitForTimeout(1500);

  // every rusher, then RBs only: the chart's names follow the filter
  await page.locator('#metric_chart_canvas').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  await page.locator('#builder-pos').scrollIntoViewIfNeeded();
  await page.selectOption('#builder-pos', 'RB');
  await page.waitForTimeout(800);
  if (new URL(page.url()).searchParams.get('pos') !== 'RB') throw new Error(`URL pos=${new URL(page.url()).searchParams.get('pos')}, want RB`);
  await page.locator('#metric_chart_canvas').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1800);

  // sort the table by its second metric: the chart redraws in that order, so the first name's tooltip is that player's
  await page.locator('#points_table thead a').nth(1).click();
  await page.waitForTimeout(800);
  const first = page.locator('#points_table tbody tr').first().locator('a, button').first();
  await first.focus();
  await page.locator('#metric_chart_canvas').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
};
