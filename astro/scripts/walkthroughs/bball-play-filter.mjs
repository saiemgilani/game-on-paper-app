// The play-by-play's player filter: pick a player and their plays stay, the ones where they are the second player named (an
// assist, a block, a steal, coming off the floor) included. Behind 'bball-pbp-controls' inside 'nba': pass
// WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const path = '/nba/game/401703372';
  const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
  const bar = page.locator('[data-pbp-controls]');
  await bar.waitFor({ timeout: 30_000 });
  await bar.scrollIntoViewIfNeeded();
  const menu = bar.locator('select[data-f="player"]');
  // the first player who is somewhere a play's second player
  const id = await page.evaluate(() => {
    const second = new Set([...document.querySelectorAll('[data-pbp-groups] tr[data-player]')].flatMap((r) => r.dataset.player.split(' ').slice(1)));
    return [...document.querySelectorAll('[data-pbp-controls] select[data-f="player"] option')].map((o) => o.value).find((v) => second.has(v));
  });
  if (!id) throw new Error('no player in the menu is second on a play');
  await menu.selectOption(id);
  await page.waitForTimeout(1200);
  const { shown, second, label } = await page.evaluate((who) => {
    const rows = [...document.querySelectorAll('[data-pbp-groups] tr[data-player]')].filter((r) => r.style.display !== 'none');
    return {
      shown: rows.length,
      second: rows.filter((r) => r.dataset.player.split(' ')[1] === who).length,
      label: document.querySelector(`[data-pbp-controls] select[data-f="player"] option[value="${who}"]`).textContent,
    };
  }, id);
  if (!label.includes(`(${shown})`)) throw new Error(`the menu says ${label}, the table shows ${shown} plays`);
  if (!second) throw new Error(`${label}: no play shown has them second`);
  // a play where they are second, on screen
  await page.evaluate((who) => {
    [...document.querySelectorAll('[data-pbp-groups] tr[data-player]')].find((r) => r.style.display !== 'none' && r.dataset.player.split(' ')[1] === who)
      .scrollIntoView({ block: 'center' });
  }, id);
  await page.waitForTimeout(1500);
};
