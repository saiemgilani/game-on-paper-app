// Open the chart builder on the scoring-opportunity metrics from the review on #293, by URL, and
// check that both axis menus show the metric titles, not raw column names. The evidence routes keep
// only path-shaped routes, so this flow is how the query-string case gets recorded.
// The menus are the v2 builder's #builder-x / #builder-y ('chart-builder-v2' is on); their titles
// come from the metric registry ('metric-registry'): "Off Points/Scoring Opportunity", where the
// pre-registry title read "Points/Opp". Since the follow-up the menus show the registry's short label ("Off Pts/Opp")
// with the full title as the option's tooltip.
export default async (page, base) => {
  await page.goto(base + '/charts/builder?x=pts_per_opp_off&y=pts_per_opp_def&season=2025', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1500);
  for (const [axis, key] of [['x', 'pts_per_opp_off'], ['y', 'pts_per_opp_def']]) {
    const menu = page.locator(`#builder-${axis}`);
    if ((await menu.count()) !== 1) throw new Error(`expected one ${axis}-axis menu (#builder-${axis}), found ${await menu.count()}`);
    const picked = await menu.evaluate((s) => ({ value: s.value, text: s.options[s.selectedIndex]?.text ?? '', title: s.options[s.selectedIndex]?.title ?? '' }));
    if (picked.value !== key) throw new Error(`${axis}-axis menu selected ${picked.value}, want ${key}`);
    // the menu shows the registry's short label ("Off Pts/Opp"); the full title rides on the option's tooltip. One of
    // them must be the registry title (the pre-registry "Points/Opp" fails both), and neither the raw key
    if (!/Points\/Scoring Opportunity/.test(`${picked.title} ${picked.text}`) || picked.text.includes('pts_per_opp')) {
      throw new Error(`${axis}-axis menu shows "${picked.text}", not the Points/Scoring Opportunity title`);
    }
    await menu.scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
  }
  await page.waitForTimeout(1500);
};
