// Print on game pages ('print-export', ACC-2026-0297): a football final, then a basketball one. The Print button calls
// window.print (stubbed here: headless Chromium has no dialog), then the page is shown with print media emulated: the
// score, both teams and the closed sections are there, and the page navigation is not.
const print = async (page, url, seen, hidden) => {
  await page.goto(url, { waitUntil: 'load', timeout: 90_000 });
  await page.waitForTimeout(2500);
  await page.evaluate(() => { window.__printed = false; window.print = () => { window.__printed = true; }; });
  await page.locator('[data-print-page]').click();
  await page.waitForFunction(() => window.__printed, null, { timeout: 10_000 });
  await page.emulateMedia({ media: 'print' });
  for (const s of seen) await page.locator(s).first().waitFor({ state: 'visible', timeout: 5000 });
  for (const s of hidden) await page.locator(s).first().waitFor({ state: 'hidden', timeout: 5000 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(1000);
  for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 700); await page.waitForTimeout(500); }
  await page.emulateMedia({ media: 'screen' });
};

export default async (page, base) => {
  await print(page, base + '/game/401856682', ['header.blog-header.d-lg-none', '#big-plays table', '#most-important-plays table'], ['.game-nav-sticky', '[data-print-page]']);
  await print(page, base + '/mbb/game/401820775', ['h1', '#shots .nba-chart'], ['[data-print-page]']);
};
