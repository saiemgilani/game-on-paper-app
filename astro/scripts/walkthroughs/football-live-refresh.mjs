// A live football game page (ACC-2026-0495): open All Plays, let the page take a new render in place (the panel stays open and
// nothing reloads), then pick "Match my broadcast", reload, and wait behind the cover with no score on it. Behind
// 'game-live-refresh' and 'game-broadcast-delay': pass WALKTHROUGH_COOKIE (see README.md). Live games only: LIVE_GAME=/game/<id>
// names one; without it the flow tries the live games pages and, when nothing is on, says so and records none.
export default async (page, base) => {
  // the page's own minute, shortened so the clip shows a refresh
  await page.addInitScript(() => { const later = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => later(fn, ms >= 60_000 && ms < 67_000 ? 5000 : ms, ...rest); });
  const go = async (path) => Boolean((await page.goto(base + path, { waitUntil: 'load', timeout: 90_000 }).catch(() => null))?.ok());
  const open = async (path) => (await go(path)) && (await page.locator('#live-refresh').count()) > 0;
  let found = process.env.LIVE_GAME ? await open(process.env.LIVE_GAME) : false;
  if (process.env.LIVE_GAME && !found) throw new Error(`${process.env.LIVE_GAME} does not refresh in place: is it live, with the flag on?`);
  for (const list of process.env.LIVE_GAME ? [] : ['/nfl/watch', '/watch']) {
    if (found || !(await go(list))) continue;
    const hrefs = await page.locator('main a[href*="/game/"], .container a[href*="/game/"], .container-fluid a[href*="/game/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute('href')))].slice(0, 3));
    for (const h of hrefs) if ((found = await open(h))) break;
  }
  if (!found) { console.log('football-live-refresh: no live game found; nothing to record'); return; }
  await page.locator('a[data-bs-toggle="collapse"][href="#all-plays"]').click();
  await page.locator('#all-plays').scrollIntoViewIfNeeded();
  // refreshes until one brings a play, 45 seconds at most (a timeout or a review can outlast that), then the page against a
  // copy fetched right after one: the same plays with the same numbers, in the panel the reader opened
  const seen = await page.evaluate(async () => {
    window.stayed = true;
    const refreshed = () => new Promise((ok, no) => {
      document.addEventListener('gop:refreshed', () => ok(), { once: true });
      setTimeout(() => no(new Error('no refresh in 30 s')), 30_000);
    });
    const plays = (doc) => [...doc.querySelectorAll('[data-plays-body="all"] > tr')].map((r) => r.textContent.replace(/\s+/g, ' ').trim());
    const start = plays(document).length;
    const until = Date.now() + 45_000;
    let turns = 0, same = false;
    do { await refreshed(); turns++; } while (plays(document).length === start && Date.now() < until);
    for (let i = 0; i < 3 && !same; i++) { // the feed can move between the two reads
      if (i) await refreshed();
      const fresh = new DOMParser().parseFromString(await (await fetch(location.href, { cache: 'no-cache' })).text(), 'text/html');
      same = plays(document).join('\n') === plays(fresh).join('\n');
    }
    return { turns, rows: `${start} -> ${plays(document).length}`, same, open: document.getElementById('all-plays').classList.contains('show') };
  });
  console.log(`football-live-refresh: ${await page.title()}: ${JSON.stringify(seen)}`);
  await page.waitForTimeout(1500);
  if (!seen.open || !(await page.evaluate(() => window.stayed))) throw new Error('the refresh lost the open panel');
  if (!seen.same) throw new Error('the refreshed plays differ from a fresh copy of the page');
  const picker = page.locator('#broadcast-delay');
  await picker.scrollIntoViewIfNeeded();
  await picker.selectOption('15');
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const cover = page.locator('#broadcast-hold');
  await cover.waitFor({ state: 'visible', timeout: 10_000 });
  if (/\d/.test(await page.title())) throw new Error(`the held page's title has the score in it: ${await page.title()}`);
  await cover.waitFor({ state: 'hidden', timeout: 20_000 });
  await picker.scrollIntoViewIfNeeded();
  await picker.selectOption('0');
  await page.waitForTimeout(1000);
  console.log('football-live-refresh: refreshed in place, held, then shown');
};
