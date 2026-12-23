// Print on game pages ('print-export', ACC-2026-0297): a football final cut to its first half, then a basketball final
// with its shot charts closed. The Print button calls window.print (stubbed here: headless Chromium has no dialog, so the
// stub fires beforeprint itself), then the page is shown with print media emulated: the score, both teams, the filter's
// name and the drawn charts are there, and the page navigation is not.
const open = async (page, url) => {
  await page.goto(url, { waitUntil: 'load', timeout: 90_000 });
  await page.waitForTimeout(2500);
};
const print = async (page, seen, hidden) => {
  await page.evaluate(() => {
    window.__printed = null;
    window.print = () => {
      window.dispatchEvent(new Event('beforeprint'));
      // what paper gets at this moment: each shot chart's marks, and whether d3 is still fading or growing one in (a bar of
      // height 0 says nothing: a distance the team never shot from keeps one)
      window.__printed = [...document.querySelectorAll('#shots .nba-chart')].map((s) => ({ marks: s.querySelectorAll('g *').length, moving: [...s.querySelectorAll('*')].some((n) => '__transition' in n) }));
    };
  });
  await page.locator('[data-print-page]').click();
  await page.waitForFunction(() => window.__printed, null, { timeout: 10_000 });
  const charts = await page.evaluate(() => window.__printed);
  if (charts.some((c) => c.marks === 0 || c.moving)) throw new Error(`a shot chart printed blank or half drawn: ${JSON.stringify(charts)}`);
  await page.emulateMedia({ media: 'print' });
  for (const s of seen) await page.locator(s).first().waitFor({ state: 'visible', timeout: 5000 });
  for (const s of hidden) await page.locator(s).first().waitFor({ state: 'hidden', timeout: 5000 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(1000);
  for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 700); await page.waitForTimeout(500); }
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
};

export default async (page, base) => {
  await open(page, base + '/game/401856682');
  // the phone layout has its own menu for the same choice, and it covers the player tables too
  const phone = await page.locator('#gp-span').isVisible();
  const span = page.locator('#gp-span:visible, #span-stats:visible').first();
  await span.scrollIntoViewIfNeeded();
  await span.selectOption({ index: 1 });
  await page.waitForTimeout(800);
  await print(page, ['header.blog-header.d-lg-none', '#team-stats [data-print-filters]', ...(phone ? ['#away-stats-panel [data-print-filters]', '#home-stats-panel [data-print-filters]'] : []), '#big-plays table', '#most-important-plays table'], ['.game-nav-sticky', '[data-print-page]']);

  await open(page, base + '/mbb/game/401820775');
  const toggle = page.locator('.panel-heading:has(+ #shots) .toggle-link, a[href="#shots"].toggle-link, [data-bs-target="#shots"]').first();
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await page.waitForTimeout(800);
  await print(page, ['h1', '#shots .nba-chart'], ['[data-print-page]']);
};
