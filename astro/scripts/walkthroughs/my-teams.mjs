// "My teams" on the scoreboard ('gop-plus', preview): open Choose teams, star the first two teams on the page,
// save, check the filter hides every game without one, then switch back to All games.
export default async (page, base) => {
  await page.goto(base + '/', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForSelector('#my-teams:not([hidden])', { timeout: 20_000 });
  await page.click('[data-my-teams-edit]');
  await page.waitForSelector('#my-teams-sheet[open]');
  const boxes = page.locator('#my-teams-sheet [data-my-team]');
  const picked = [await boxes.nth(0).getAttribute('value'), await boxes.nth(1).getAttribute('value')];
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.waitForTimeout(600);
  await page.click('#my-teams-sheet button[value="save"]');
  await page.waitForTimeout(800);
  const shown = await page.locator('.row [data-team-ids]:not([hidden])').evaluateAll((els) => els.map((e) => e.getAttribute('data-team-ids')));
  if (!shown.length || shown.some((ids) => !ids.split(',').some((id) => picked.includes(id)))) {
    throw new Error(`the filter kept a game without a starred team: ${shown.join(' ')}`);
  }
  await page.waitForTimeout(1500);
  await page.click('[data-my-teams-view="all"]');
  await page.waitForTimeout(1500);
};
