// nba.com's Inside the Game panels ('bball-inside-the-game'): the NBA player page's panel, the team page's zone defense and
// leaders, and a 2026-27 final's report (opening "Every shot" when there is one). Behind 'bball-inside-the-game' inside
// 'nba': pass WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on. Until the Data API has the
// tables, each panel shows its "temporarily unavailable" line: the clip records that it fails soft.
export default async (page, base) => {
  for (const path of ['/nba/players/1629029?season=2027', '/nba/team/1610612751?season=2027', '/nba/game/401909088']) {
    const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
    await page.waitForSelector('#inside-the-game', { timeout: 30_000 });
    await page.locator('#inside-the-game').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    const shots = page.locator('#itg-shots summary');
    if (await shots.count()) { await shots.click(); await page.waitForTimeout(1500); }
  }
};
