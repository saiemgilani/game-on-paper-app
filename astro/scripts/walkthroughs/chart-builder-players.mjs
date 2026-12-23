// Chart Builder player mode ('chart-builder-players', roadmap S4.2): from the team chart, switch the bar to
// Players / Receiving and Plot; then narrow to wide receivers with 60+ targets and switch the marks to logos,
// each applied live and written back to the URL; then tab to the table's first name, which shows that
// player's tooltip on the chart.
export default async (page, base) => {
  await page.goto(base + '/charts/builder?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1200);
  await page.selectOption('#builder-entity', 'player');
  await page.selectOption('#builder-category', 'receiving');
  await page.waitForTimeout(600);
  // 'gop-plus' on for this run (the select reads "Players (Plus)"): without an entitlement, Plot lands on the Plus card
  if (/\(Plus\)/.test(await page.locator('#builder-entity option[value="player"]').innerText())) {
    await Promise.all([page.waitForURL(/\/pricing/, { timeout: 90_000 }), page.click('#plot-chart')]);
    return;
  }
  await Promise.all([page.waitForURL(/entity=player/, { timeout: 90_000 }), page.click('#plot-chart')]);
  await page.waitForLoadState('networkidle', { timeout: 90_000 });
  await page.waitForTimeout(1500);
  const count = page.locator('#player-count');
  if (!/qualified receivers/.test(await count.innerText())) throw new Error(`count line reads "${await count.innerText()}"`);

  // clientWidth, not innerWidth: a phone's innerWidth grows with the overflow it should catch
  const [content, screen] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  if (content > screen) throw new Error(`the page is ${content}px wide on a ${screen}px screen`);

  await page.locator('#builder-pos').scrollIntoViewIfNeeded();
  await page.selectOption('#builder-pos', 'WR');
  await page.fill('#builder-min', '60');
  await page.locator('#builder-min').press('Enter');
  await page.locator('#builder-min').blur();
  await page.waitForTimeout(800);
  await page.selectOption('#builder-marks', 'logos');
  await page.waitForTimeout(1200);
  const url = new URL(page.url());
  for (const [k, v] of [['entity', 'player'], ['category', 'receiving'], ['pos', 'WR'], ['min', '60'], ['mode', 'logos']]) {
    if (url.searchParams.get(k) !== v) throw new Error(`URL ${k}=${url.searchParams.get(k)}, want ${v}`);
  }
  if (!/at least 60 targets/.test(await count.innerText())) throw new Error(`count line reads "${await count.innerText()}"`);
  await page.locator('#metric_chart_canvas').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);

  // keyboard: focusing a name shows that player's tooltip on the chart
  const first = page.locator('#points_table tbody tr').first().locator('a, button').first();
  await first.focus();
  await page.locator('#metric_chart_canvas').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await page.locator('#points_table').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
};
