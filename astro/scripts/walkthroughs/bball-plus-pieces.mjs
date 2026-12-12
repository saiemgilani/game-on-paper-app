// ACC-2026-0360 ('bball-my-teams', 'bball-csv-export'; the evidence build forces every 'preview' flag on): My teams on a
// status-sectioned college scoreboard (star one team, the filter keeps only its games, back to All games), then the
// final NBA game page's "Download CSV" line and its two Plus export links (a click needs Plus, so the hrefs are checked).
export default async (page, base) => {
  await page.goto(base + '/mbb/scoreboard?date=2025-02-22', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForSelector('#my-teams', { state: 'visible', timeout: 20_000 });
  await page.click('[data-my-teams-edit]');
  await page.waitForSelector('#my-teams-sheet[open]');
  const box = page.locator('#my-teams-sheet [data-my-team]').first();
  const picked = await box.getAttribute('value');
  await box.check();
  await page.waitForTimeout(600);
  await page.click('#my-teams-sheet button[value="save"]');
  await page.waitForTimeout(800);
  const shown = await page.locator('.row > .col-xl-3').evaluateAll((els) => els.filter((e) => e.checkVisibility())
    .map((e) => [...e.querySelectorAll('img[class*="team-logo-"]')].map((i) => /team-logo-(\S+)/.exec(i.className)?.[1])));
  if (!shown.length || shown.some((ids) => !ids.includes(picked))) throw new Error(`the filter kept a game without team ${picked}`);
  await page.waitForTimeout(1500);
  await page.click('[data-my-teams-view="all"]');
  await page.waitForTimeout(1500);

  await page.goto(base + '/nba/game/401909088', { waitUntil: 'networkidle', timeout: 90_000 });
  const line = page.locator('#plus-export');
  await line.scrollIntoViewIfNeeded();
  const hrefs = await line.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  if (hrefs.join(' ') !== '/plus/export/nba/401909088/plays.csv /plus/export/nba/401909088/box.csv') throw new Error(`export links: ${hrefs.join(' ')}`);
  await page.waitForTimeout(2000);
};
