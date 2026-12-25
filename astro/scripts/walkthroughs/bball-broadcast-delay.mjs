// "Match my broadcast" on a live basketball game page (ACC-2026-0495): pick a delay in the Latest panel, see the next refresh
// held that long, reload, and the page waits that long behind a cover with no score. Behind 'bball-broadcast-delay' and
// 'bball-latest-strip': pass WALKTHROUGH_COOKIE (see README.md). It shows on a live game only: LATEST_GAME=/nba/game/<id>
// names one; without it the flow tries each league's scoreboard and, when nothing is live, says so and records none.
export default async (page, base) => {
  // the strip's own 30 seconds between reads, shortened so the clip shows one
  await page.addInitScript(() => { const later = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => later(fn, ms === 30_000 ? 4000 : ms, ...rest); });
  const picker = page.locator('#broadcast-delay');
  const open = async (path) => {
    const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => null);
    return Boolean(res?.ok()) && (await picker.count()) > 0;
  };
  let found = process.env.LATEST_GAME ? await open(process.env.LATEST_GAME) : false;
  if (process.env.LATEST_GAME && !found) throw new Error(`${process.env.LATEST_GAME} has no broadcast delay picker: is it live, with both flags on?`);
  for (const league of process.env.LATEST_GAME ? [] : ['nba', 'mbb', 'wbb', 'wnba']) {
    if (found) break;
    await open(`/${league}/scoreboard`);
    const hrefs = (await page.locator('a.btn:has-text("Stats")').evaluateAll((as) => as.map((a) => a.getAttribute('href')))).slice(0, 3);
    for (const h of hrefs) if ((found = await open(h))) break;
  }
  if (!found) { console.log('bball-broadcast-delay: no live game found; nothing to record'); return; }
  await picker.scrollIntoViewIfNeeded();
  await picker.selectOption('15');
  // the strip's next read of the page, and how long after it the strip changed
  const held = await page.evaluate(() => new Promise((ok, no) => {
    const real = window.fetch;
    let read = 0;
    window.fetch = async (...args) => {
      const res = await real(...args);
      if (String(args[0]) === location.href && !read) read = performance.now();
      return res;
    };
    new MutationObserver((_, seen) => { seen.disconnect(); ok(read ? (performance.now() - read) / 1000 : 0); }).observe(document.querySelector('[data-latest-poll]'), { childList: true });
    setTimeout(() => no(new Error('the strip did not refresh in 60 s')), 60_000);
  }));
  console.log(`bball-broadcast-delay: ${await page.title()}: a refresh was held ${held.toFixed(1)} s`);
  if (held < 15 || held > 25) throw new Error(`a 15 second delay held a refresh ${held.toFixed(1)} s`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const cover = page.locator('#broadcast-hold');
  await cover.waitFor({ state: 'visible', timeout: 10_000 });
  if (/ \d+ (at|\|) /.test(await page.title())) throw new Error(`the held page's title has the score in it: ${await page.title()}`);
  await cover.waitFor({ state: 'hidden', timeout: 20_000 });
  console.log('bball-broadcast-delay: held, then shown');
  await picker.scrollIntoViewIfNeeded();
  await picker.selectOption('0');
  await page.waitForTimeout(1000);
};
