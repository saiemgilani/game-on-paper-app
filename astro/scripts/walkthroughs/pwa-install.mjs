// 'pwa' (NM-0385): the app manifest, the service worker and the install line, then the offline behavior. A headless
// browser never gets Chrome's install prompt, so the flow sends the page a beforeinstallprompt event (on an iOS user
// agent the line shows the Add to Home Screen steps without one). Offline, a final game opened before is read from the
// worker's copy and a page it never kept shows public/offline.html.
const FINAL = '/game/401856682';

export default async (page, base) => {
  await page.goto(base + FINAL, { waitUntil: 'networkidle', timeout: 60_000 });
  const manifest = await page.locator('link[rel="manifest"]').getAttribute('href');
  if (manifest !== '/app.webmanifest') throw new Error(`manifest link is ${manifest}, want /app.webmanifest`);
  await page.evaluate(() => Promise.race([navigator.serviceWorker.ready,
    new Promise((_, no) => setTimeout(() => no(new Error('service worker not active after 15 s')), 15_000))]));
  // An installed worker alone does not prove both offline assets survived
  // activation. Check the active shell in the fresh walkthrough profile.
  await page.waitForFunction(async () => {
    if (!navigator.serviceWorker.controller) return false;
    const keys = (await caches.keys()).filter(k => k.startsWith('gop-shell-'));
    if (keys.length !== 1) return false;
    const shell = await caches.open(keys[0]);
    const page = await shell.match('/offline');
    const icon = await shell.match('/assets/img/web-app-manifest-192x192.png');
    return page?.ok && page.headers.get('content-type')?.split(';')[0] === 'text/html'
      && icon?.ok && icon.headers.get('content-type') === 'image/png';
  }, undefined, { timeout: 10_000 });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt')));
  const line = page.locator('#pwa-install');
  await line.waitFor({ state: 'visible', timeout: 10_000 });
  await line.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  // a reload under the active worker lets it see the final's X-GOP-Offline answer and keep it
  const response = await page.reload({ waitUntil: 'networkidle', timeout: 60_000 });
  if (!response?.ok() || response.url() !== base + FINAL || !response.fromServiceWorker()) {
    throw new Error('Expected the final game under an active service worker');
  }
  // Cache writes run behind the response. A missed write must not be
  // mistaken for a game still waiting on settlement.
  const marked = await response.headerValue('x-gop-offline') === 'final';
  // A preview cookie can add no-store even when the underlying game is settled.
  const privatePage = /(?:^|,)\s*(private|no-store)\b/i.test(await response.headerValue('cache-control') ?? '');
  const eligible = marked && !privatePage;
  if (eligible) await page.waitForFunction(async () => {
    const copy = await (await caches.open('gop-pages-v1')).match(location.href, { ignoreVary: true });
    return copy?.headers.get('x-gop-offline') === 'final';
  }, undefined, { timeout: 10_000 });
  const kept = await page.evaluate(async () =>
    !!(await (await caches.open('gop-pages-v1')).match(location.href, { ignoreVary: true })));
  if (!eligible && kept) throw new Error('Unexpected saved game on an ineligible response. Use a clean browser context.');
  const title = await page.title();
  // a held page is a fair outcome on a build whose data reads differ; the log keeps it apart from an offline failure
  console.log(kept ? `pwa-install: ${FINAL} kept for offline` : `pwa-install: ${FINAL} held offline (marked=${marked}, private=${privatePage})`);
  await page.context().setOffline(true);
  try {
    await page.goto(base + FINAL, { timeout: 30_000 });
    if (kept && await page.getByText("You're offline").count()) throw new Error('a kept final showed the offline page');
    if (kept && await page.title() !== title) throw new Error(`offline, ${FINAL} showed "${await page.title()}", not the kept "${title}"`);
    if (!kept) await page.getByText("You're offline").waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(2000);
    await page.goto(base + '/glossary', { timeout: 30_000 });
    await page.getByText("You're offline").waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(2000);
  } finally {
    await page.context().setOffline(false);
  }
};
