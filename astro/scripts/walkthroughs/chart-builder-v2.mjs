// Chart Builder v2: change X and Y, press Random, then Plot. Nothing navigates before Plot,
// and Plot loads the canonical builder URL (a cached GET; no client-side fetch).
export default async (page, base) => {
  const start = base + '/charts/builder?season=2025&x=adj_off_epa&y=adj_def_epa';
  await page.goto(start, { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('#builder-controls').count()) !== 1) throw new Error('expected the control bar above the chart');
  await page.waitForTimeout(1200);
  const loaded = page.url();
  // the logos taint the canvas (no toDataURL), so compare what it shows
  const chart = () => page.locator('#metric_chart_canvas').screenshot();
  const before = await chart();

  await page.selectOption('#builder-x', 'success_off');
  await page.waitForTimeout(800);
  await page.selectOption('#builder-y', 'success_def');
  await page.waitForTimeout(800);
  // Random promises two different metrics, not a new pair: press again while it lands on the pair
  // already picked or the one loaded (Plot must change the URL)
  const pair = async () => [await page.inputValue('#builder-x'), await page.inputValue('#builder-y')];
  let [x, y] = ['success_off', 'success_def'];
  for (let i = 0; i < 10 && ((x === 'success_off' && y === 'success_def') || (x === 'adj_off_epa' && y === 'adj_def_epa')); i++) {
    await page.click('#random-axes');
    await page.waitForTimeout(i === 0 ? 1200 : 200);
    [x, y] = await pair();
  }
  if (page.url() !== loaded) throw new Error('a select or Random navigated before Plot');
  if (x === y) throw new Error(`Random put ${x} on both axes`);
  if (x === 'adj_off_epa' && y === 'adj_def_epa') throw new Error('Random kept the loaded pair ten times');
  const titles = await page.evaluate(() => ['#builder-x', '#builder-y'].map((s) => document.querySelector(s).selectedOptions[0].text.replace(/ \(Plus\)$/, '')));

  await Promise.all([page.waitForURL((u) => u.toString() !== loaded, { timeout: 90_000 }), page.click('#plot-chart')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  const got = new URL(page.url());
  const want = new URL(base + `/charts/builder?season=2025&x=${x}&y=${y}`);
  if (got.pathname + got.search !== want.pathname + want.search) throw new Error(`not the canonical URL: ${got.pathname}${got.search}`);
  // a random pair can be one the season has no values for: then the chart is one line of text, not a canvas
  const empty = page.locator('#chart_container > p');
  if (await empty.count()) {
    // the note is the ChartNoteError message: "No data for X vs Y in 2025." plus the contact line
    if (!/^No data for .+ in 2025\./.test(await empty.innerText())) throw new Error(`unexpected empty state: ${await empty.innerText()}`);
  } else if ((await chart()).equals(before)) throw new Error('the chart did not redraw');
  const head = await page.locator('#points_table thead').innerText();
  if (!titles.every((t) => head.includes(t))) throw new Error(`the table is not titled ${titles.join(' / ')}: ${head}`);
  await page.locator('#points_table').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
};
