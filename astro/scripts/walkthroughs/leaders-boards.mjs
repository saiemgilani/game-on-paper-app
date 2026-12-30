// The /leaders boards and the all-time coach view (ACC-2026-0450). First Team Leaders ('team-leaders'): the all-time board, then another stat from the Metric menu, then the programs
// view, then one season, each keeping the stat picked. The evidence build forces every 'preview' flag on, so the page renders.
// A reader without Plus gets an all-time view's teaser ('plus-teasers'): its first five rows and the Plus card, which this accepts.
export default async (page, base) => {
  await page.goto(base + '/leaders/teams', { waitUntil: 'networkidle', timeout: 90_000 });
  const rows = () => page.locator('#team-leaders tbody tr').count();
  const full = async () => ((await page.locator('#plus-teaser').count()) === 1 ? 5 : 100);
  if ((await rows()) !== (await full())) throw new Error('the all-time board does not list 100 team-seasons');
  const pick = async (label, option, url) => {
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.getByLabel(label, { exact: true }).selectOption(option)]);
    await page.waitForLoadState('networkidle');
    if ((await rows()) === 0) throw new Error(`no rows after picking ${option}`);
    await page.waitForTimeout(2000);
  };
  await page.waitForTimeout(2000);
  const find = page.getByRole('searchbox', { name: 'Find a metric' });
  await find.fill('zzzz');
  if (await page.locator('#leader-metric').isEnabled()) throw new Error('Empty metric results must disable selection');
  await find.fill('rush');
  await pick('Rank teams by metric', '/leaders/teams?sort=success_off_rush', /sort=success_off_rush/);
  await Promise.all([
    page.waitForURL(/view=programs&sort=success_off_rush/, { timeout: 60_000 }),
    page.getByRole('link', { name: /Program averages/ }).click(),
  ]);
  if ((await rows()) === 0) throw new Error('no rows in the program averages');
  await pick('Season', '/leaders/teams?season=2025&sort=success_off_rush', /season=2025/);
  for (const key of ['havoc_off', 'havoc_def']) {
    if (!await page.locator('a[data-leader-view="metric"][href*="sort=' + key + '"]').isVisible()) {
      throw new Error('Missing season Havoc shortcut: ' + key);
    }
  }
  if ((await full()) === 5) throw new Error('one season is free, yet it shows the Plus card');
  await page.locator('[data-leader-search]').fill('zzz-no-team');
  await page.locator('[data-clear-leaders]').click();
  if (!await page.locator('#team-leaders tbody tr:visible').count()) throw new Error('Missing teams after reset');
  await page.locator('#team-leaders [data-order="team"] button').press('Enter');
  await page.getByRole('button', { name: 'Sort by original rank' }).press('Enter');
  if (await page.locator('#team-leaders tbody td').first().textContent() !== '1') throw new Error('Rank order not restored');
  const heading = page.locator('#team-leaders [data-order="EPAplay_off_rush"]');
  await heading.getByRole('button').click();
  if (await heading.getAttribute('aria-sort') !== 'descending' || new URL(page.url()).searchParams.get('sort') !== 'success_off_rush') {
    throw new Error('sorting the rushing EPA column must keep the original success metric');
  }
  const firstRank = () => page.locator('#team-leaders tbody tr:not([hidden]) td').first().innerText();
  if (!/^(T-)?1$/.test((await firstRank()).trim()) || !/rush/i.test(await page.locator('[data-ranked-by]').first().innerText())) {
    throw new Error('Rk did not follow the rushing EPA sort');
  }
  await heading.getByRole('button').press('Enter');
  if (await heading.getAttribute('aria-sort') !== 'ascending') throw new Error('keyboard sort did not reverse rushing EPA');
  if (/^(T-)?1$/.test((await firstRank()).trim())) throw new Error('reversing the sort renumbered the worst team first');
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(1500);
  // Special Teams Leaders ('special-teams-leaders'): kicking, then punting
  await page.goto(base + '/leaders/special-teams', { waitUntil: 'networkidle', timeout: 90_000 });
  await Promise.all([page.waitForURL(/view=punting/, { timeout: 60_000 }), page.getByLabel('Category', { exact: true }).selectOption('/leaders/special-teams?view=punting')]);
  if ((await page.locator('#special-teams-leaders tbody tr').count()) !== (await full())) throw new Error('the punting board does not list 100 player-seasons');
  await page.waitForTimeout(2000);
  const punts = page.locator('#special-teams-leaders');
  const attempts = punts.locator('[data-order="punts"]');
  await attempts.getByRole('button').press('Enter');
  if (await attempts.getAttribute('aria-sort') !== 'descending') throw new Error('Punts should sort highest first');
  await attempts.getByRole('button').press('Space');
  if (await attempts.getAttribute('aria-sort') !== 'ascending' || new URL(page.url()).searchParams.has('sort')) {
    throw new Error('Reordering players must preserve the punting qualification metric');
  }
  await punts.getByRole('button', { name: 'Sort by original rank' }).click();
  if (!/^(T-)?1$/.test(await punts.locator('tbody td').first().textContent())) throw new Error('Original punting rank lost');
  // the coach boards ('coach-all-time'): from careers to every single season
  await page.goto(base + '/coaches/splits', { waitUntil: 'networkidle', timeout: 90_000 });
  await Promise.all([page.waitForURL(/view=seasons/, { timeout: 60_000 }), page.locator('#coach-season').selectOption('/coaches/splits?view=seasons')]);
  if ((await page.locator('.coach-board tbody tr').count()) !== (await full())) throw new Error('the all-time coach view does not list 100 seasons');
  await page.waitForTimeout(2000);
};
