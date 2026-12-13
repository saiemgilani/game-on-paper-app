// 'web-push' (NM-0385 Phase 1): the bell on an NFL game that has not finished. Follow it (the browser is granted
// notifications, and its push subscription is stubbed: a headless browser has no push service), see it turn on, reload
// (the follow is kept in this browser), then stop the alert. The bell renders only with the VAPID public key set: on a
// build without one (the PR evidence build) there is no bell, and the flow logs that and ends.
const FAKE_KEYS = {
  // RFC 8291's example user-agent keys: well-formed, never a real subscription
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};

export default async (page, base) => {
  await page.context().grantPermissions(['notifications'], { origin: new URL(base).origin });
  await page.addInitScript((keys) => {
    if (!window.PushManager) return;
    // the fake subscription outlives a reload, as a real one does (its key is kept in sessionStorage)
    const STORE = 'walkthrough-push-key';
    const make = (key) => ({
      endpoint: 'https://fcm.googleapis.com/fcm/send/walkthrough',
      options: { applicationServerKey: key.buffer },
      toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/walkthrough', keys }),
      unsubscribe: async () => { sessionStorage.removeItem(STORE); return true; },
    });
    PushManager.prototype.getSubscription = async () => {
      const saved = sessionStorage.getItem(STORE);
      return saved ? make(Uint8Array.from(JSON.parse(saved))) : null;
    };
    PushManager.prototype.subscribe = async (o) => {
      const key = new Uint8Array(o.applicationServerKey);
      sessionStorage.setItem(STORE, JSON.stringify([...key]));
      return make(key);
    };
  }, FAKE_KEYS);

  await page.goto(base + '/nfl', { waitUntil: 'networkidle', timeout: 60_000 });
  const hrefs = [...new Set(await page.locator('a[href*="/nfl/game/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href'))))];
  let bell = null;
  for (const href of hrefs.slice(0, 8)) {
    await page.goto(base + href.replace(/^https?:\/\/[^/]+/, ''), { waitUntil: 'networkidle', timeout: 60_000 });
    if (await page.locator('button[data-push-follow]').count()) { bell = page.locator('button[data-push-follow]:visible').first(); break; }
  }
  if (!bell) {
    console.log('web-push: no bell on this build (no VAPID public key, or no NFL game on the scoreboard has yet to finish)');
    return;
  }
  await bell.waitFor({ state: 'visible', timeout: 10_000 });
  await bell.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await bell.click();
  await page.locator('button[data-push-follow][aria-pressed="true"]:visible').waitFor({ timeout: 15_000 });
  console.log(`web-push: followed ${page.url().replace(base, '')}`);
  await page.waitForTimeout(2000);
  await page.reload({ waitUntil: 'networkidle', timeout: 60_000 });
  await page.locator('button[data-push-follow][aria-pressed="true"]:visible').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  // the unfollow must reach the server, not only turn the bell off
  const unfollowed = page.waitForResponse((r) => r.url().includes('/api/push') && r.request().postData()?.includes('"unfollow"'), { timeout: 15_000 });
  await page.locator('button[data-push-follow]:visible').first().click();
  const res = await unfollowed;
  if (!res.ok()) throw new Error(`web-push: unfollow answered ${res.status()}`);
  await page.locator('button[data-push-follow][aria-pressed="false"]:visible').waitFor({ timeout: 15_000 });
  await page.waitForTimeout(2000);
};
