// The basketball Header's grouped menus (the 2026-12-11 regroup): on /nba/scoreboard open Leaderboards and follow
// Team Ratings to its board, open Season and follow Best Games, open Tools and follow Compare Players; then on
// /mbb/scoreboard open Season (Tournaments) and Tools (Bracketology). Each league is behind its preview flag: pass
// WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on. On a phone the menus sit behind
// the navbar toggler, so the flow opens it first.
const pre = process.env.WALKTHROUGH_COOKIE ? '/preview' : '';
export default async (page, base) => {
  const go = async (path) => {
    const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
  };
  const nav = page.locator('#navOptions');
  const open = async (menu) => {
    const directory = nav.locator('#task-strip [data-open="Directory"]');
    if (await directory.isVisible()) {
      await directory.click();
      await nav.locator('#task-directory').waitFor();
      return;
    }
    const toggler = page.locator('button[data-bs-target="#navOptions"]');
    if (await toggler.isVisible() && !(await nav.isVisible())) { await toggler.click(); await page.waitForTimeout(500); }
    await nav.locator('a.dropdown-toggle', { hasText: menu }).click();
    await page.waitForTimeout(1200);
  };
  const follow = async (label, url) => {
    await Promise.all([page.waitForURL(url), nav.locator('a.dropdown-item, #task-directory a', { hasText: label }).first().click()]);
    await page.waitForTimeout(1500);
  };
  await go(`${pre}/nba/scoreboard`);
  await open('Leaderboards');
  await follow('Team Ratings', /board=teams/);
  await open('Season');
  await follow('Best Games', /\/best-games/);
  await open('Tools');
  await follow('Compare Players', /\/players\/compare/);
  await go(`${pre}/mbb/scoreboard`);
  await open('Season');
  await page.keyboard.press('Escape');
  await open('Tools');
  await page.waitForTimeout(1000);
};
