// "My teams" on the scoreboard ('gop-plus', preview): open Choose teams, star the first two teams on the page,
// save, check the filter hides every game without one, then switch back to All games.
export default async (page, base) => {
  await page.goto(base + '/', { waitUntil: 'networkidle', timeout: 90_000 });
  // real visibility, not the attribute: a display utility on the hidden element once kept it on screen
  await page.waitForSelector('#my-teams', { state: 'visible', timeout: 20_000 });
  await page.click('[data-my-teams-edit]');
  await page.waitForSelector('#my-teams-sheet[open]');
  const boxes = page.locator('#my-teams-sheet [data-my-team]');
  const picked = [await boxes.nth(0).getAttribute('value'), await boxes.nth(1).getAttribute('value')];
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.waitForTimeout(600);
  await page.click('#my-teams-sheet button[value="save"]');
  await page.waitForTimeout(800);
  // what is on screen: the cards on desktop, the compact rows on a phone; a game's teams are its logos' team-logo-<id>
  const shown = await page.locator('.game-banner, .row.mb-3 > .col-xl-3').evaluateAll((els) => els.filter((e) => e.checkVisibility())
    .map((e) => [...e.querySelectorAll('img[class*="team-logo-"]')].map((i) => /team-logo-(\S+)/.exec(i.className)?.[1]).join(',')));
  if (!shown.length || shown.some((ids) => !ids.split(',').some((id) => picked.includes(id)))) {
    throw new Error(`the filter kept a game without a starred team: ${shown.join(' ')}`);
  }
  await page.waitForTimeout(1500);
  await page.click('[data-my-teams-view="all"]');
  await page.waitForTimeout(1500);
};
