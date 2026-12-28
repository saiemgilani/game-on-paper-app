// A live football game page hears a score before its next refresh (ACC-2026-0458, 'live-score-push').
// On the deployed site (or with LIVE_SOCKET=real) it waits for the live writer's own lines, three minutes at most, and says how
// long each took from the writer to the header. Anywhere else no writer posts, so a stand-in socket sends the page's own score
// with one point more for the home team and "stand-in score" in the clock's place, dated just after the page, and the clip shows that arrive and a newer render replace it.
// Live games only: LIVE_GAME=/game/<id> names one; without it the flow tries the live games pages and, when nothing is on, says
// so and records none.
export default async (page, base) => {
  const real = process.env.LIVE_SOCKET === 'real' || new URL(base).hostname === 'gameonpaper.com';
  const lines = [];
  let asked = 0, socket;
  if (real) page.on('websocket', (ws) => { asked++; ws.on('framereceived', ({ payload }) => { if (String(payload).startsWith('{')) lines.push({ at: Date.now(), ...JSON.parse(String(payload)) }); }); });
  // the page's own minute, shortened so the clip shows a refresh (not with real lines: a render would beat them)
  else await page.addInitScript(() => { const later = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => later(fn, ms >= 60_000 && ms < 67_000 ? 9000 : ms, ...rest); });
  if (!real) await page.routeWebSocket(/\/api\/live\/(cfb|nfl)\/\d+$/, (ws) => { asked++; socket = ws; });
  const go = async (path) => Boolean((await page.goto(base + path, { waitUntil: 'load', timeout: 90_000 }).catch(() => null))?.ok());
  const open = async (path) => (await go(path)) && (await page.locator('#live-push').count()) > 0;
  let found = process.env.LIVE_GAME ? await open(process.env.LIVE_GAME) : false;
  if (process.env.LIVE_GAME && !found) throw new Error(`${process.env.LIVE_GAME} does not listen for a score: is it live, with the flag on?`);
  for (const list of process.env.LIVE_GAME ? [] : ['/nfl/watch', '/watch']) {
    if (found || !(await go(list))) continue;
    const hrefs = await page.locator('main a[href*="/game/"], .container a[href*="/game/"], .container-fluid a[href*="/game/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute('href')))].slice(0, 3));
    for (const h of hrefs) if ((found = await open(h))) break;
  }
  if (!found) { console.log('football-live-push: no live game found; nothing to record'); return; }
  const header = () => page.evaluate(() => [...document.querySelectorAll('.blog-header h1, .blog-header p')].filter((e) => e.offsetParent && /@|LIVE|Final/.test(e.textContent)).map((e) => e.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
  const name = await page.title(), before = await header();
  await page.waitForTimeout(2000);
  if (!asked) throw new Error('the page never opened its connection');

  if (real) {
    const seen = [];
    let shown = before;
    for (const end = Date.now() + 180_000; Date.now() < end && seen.length < 3;) {
      await page.waitForTimeout(250);
      const now = await header();
      if (now === shown) continue;
      shown = now;
      const last = lines.at(-1);
      if (last?.detail && now.includes(last.detail)) seen.push(`${now} (${((Date.now() - last.ts) / 1000).toFixed(1)} s after the writer sent it)`);
    }
    console.log(`football-live-push: ${name}: ${asked} connections, ${lines.length} lines, ${seen.length ? `shown: ${JSON.stringify(seen)}` : 'none changed the header'}`);
    // the first is the line held when the page connected, which the page may be past; one that came after it has to show
    if (lines.length > 1 && lines.at(-1).detail && !shown.includes(lines.at(-1).detail)) throw new Error(`the newest line never showed: ${JSON.stringify(lines.at(-1))} on ${shown}`);
    if (!lines.length) throw new Error('no line came: does the live writer follow this game, and are its posts let in?');
    return;
  }
  const score = await page.evaluate(() => /^.*? (\d+) @ .*? (\d+)$/.exec(document.querySelector('.blog-header h1').textContent.replace(/\s+/g, ' ').trim())?.slice(1).map(Number));
  if (!score) throw new Error(`no score in the header: ${before}`);
  const built = await page.evaluate(() => Date.parse(document.querySelector('[data-flag="game-updated-stamp"] time').getAttribute('datetime')));
  socket.send(JSON.stringify({ seq: 1, ts: built + 1, status: 'in', detail: 'stand-in score', away: score[0], home: score[1] + 1 }));
  await page.waitForTimeout(500);
  const pushed = await header();
  if (!pushed.includes('LIVE - stand-in score') || !new RegExp(` ${score[1] + 1}( |$)`).test(pushed)) throw new Error(`the line is not in the header: ${pushed}`);
  await page.waitForTimeout(3000);
  await page.evaluate(() => new Promise((ok, no) => {
    document.addEventListener('gop:refreshed', () => setTimeout(ok, 100), { once: true });
    setTimeout(() => no(new Error('no refresh in 55 s')), 55_000);
  }));
  console.log(`football-live-push: ${name}: ${before} -> ${pushed} -> ${await header()} after the refresh`);
  await page.waitForTimeout(1000);
};
