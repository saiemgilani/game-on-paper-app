// Shared runner for the promotion tours (promote-*.mjs), not a steps module itself. It runs several existing
// flows back to back in one recording, so one PR can cover a batch of flags within the evidence workflow's
// four-module limit. After each stop it writes a full-page shot at the current width, for the visual QA, and
// at the end a log of console errors, page errors and each stop's result into $OUT (the run's artifact).
// Each stop logs its start and end second from the tour's start (the clip's timeline, give or take the page
// creation), so an annotated video can caption it. A failed stop does not end the tour, so the rest still
// records; failures are logged (stderr + the json), not thrown, so the clip survives (see the end of tour()).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appliedScheme } from '../lib/browser.mjs';
import { qaProbe } from './_qa-probe.mjs';

const OUT = process.env.OUT ?? 'img/walkthrough';

/** @param {string} name @param {Array<[string, (page: any, base: string) => Promise<void>]>} stops */
export const tour = (name, stops) => async (page, base) => {
  const dev = page.viewportSize().width >= 768 ? 'desktop' : 'mobile';
  // the applied scheme names the artifacts too, so a light and a dark run keep their own evidence
  const scheme = await appliedScheme(page);
  const tag = `${dev}-${scheme}`;
  const log = { tour: name, dev, scheme, stops: [], console: [], pageErrors: [] };
  const start = Date.now();
  const at = () => Math.round((Date.now() - start) / 100) / 10;
  page.on('console', (m) => { if (m.type() === 'error') log.console.push(`${page.url().replace(base, '')}: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => log.pageErrors.push(`${page.url().replace(base, '')}: ${String(e.message).slice(0, 300)}`));
  for (const [label, flow] of stops) {
    const from = at();
    try {
      await flow(page, base);
      log.stops.push({ label, ok: true, url: page.url().replace(base, ''), from, to: at() });
    } catch (e) {
      log.stops.push({ label, ok: false, url: page.url().replace(base, ''), from, to: at(), error: String(e.message).split('\n')[0].slice(0, 300) });
    }
    // overflow / clipped text / small targets / unnamed controls on the page as the stop left it (_qa-probe.mjs)
    try { log.stops.at(-1).qa = await page.evaluate(qaProbe); } catch (e) { log.stops.at(-1).qa = { error: String(e.message).slice(0, 200) }; }
    try {
      await page.screenshot({ path: join(OUT, `qa-${name}-${label}-${tag}.jpg`), type: 'jpeg', quality: 80, fullPage: true });
    } catch { /* a shot is evidence, not the flow */ }
  }
  writeFileSync(join(OUT, `qa-${name}-${tag}.json`), JSON.stringify(log, null, 2));
  // Not a throw: walkthrough.mjs drops the clip of a flow that throws, and one missing panel should
  // not cost the recording of the other stops. The failures go to stderr (the run's log) and the json.
  const failed = log.stops.filter((s) => !s.ok);
  if (failed.length) console.error(`TOUR FAILURES ${name} (${tag}): ${failed.map((s) => `${s.label}: ${s.error}`).join(' | ')}`);
};

/** Open a route and give it a slow scroll so the clip shows the whole page. */
export const visit = (route, { settle = 1500, scrolls = 4 } = {}) => async (page, base) => {
  const res = await page.goto(base + route, { waitUntil: 'networkidle', timeout: 90_000 });
  if (res && res.status() >= 400) throw new Error(`${route}: HTTP ${res.status()}`);
  await page.waitForTimeout(settle);
  for (let i = 0; i < scrolls; i++) {
    await page.evaluate(() => window.scrollBy({ top: Math.round(window.innerHeight * 0.8), behavior: 'smooth' }));
    await page.waitForTimeout(900);
  }
};
