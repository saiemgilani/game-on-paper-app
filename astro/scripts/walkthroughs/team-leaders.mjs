// Team Leaders ('team-leaders', ACC-2026-0450): the all-time board, then another stat from the Metric menu, then the programs
// view, then one season, each keeping the stat picked. The evidence build forces every 'preview' flag on, so the page renders.
export default async (page, base) => {
  await page.goto(base + '/leaders/teams', { waitUntil: 'networkidle', timeout: 90_000 });
  const rows = () => page.locator('#team-leaders tbody tr').count();
  if ((await rows()) !== 100) throw new Error('the all-time board does not list 100 team-seasons');
  const pick = async (label, option, url) => {
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.getByLabel(label, { exact: true }).selectOption(option)]);
    await page.waitForLoadState('networkidle');
    if ((await rows()) === 0) throw new Error(`no rows after picking ${option}`);
    await page.waitForTimeout(2000);
  };
  await page.waitForTimeout(2000);
  await pick('Metric', '/leaders/teams?sort=success_off_rush', /sort=success_off_rush/);
  await pick('Season', '/leaders/teams?view=programs&sort=success_off_rush', /view=programs/);
  await pick('Season', '/leaders/teams?season=2025&sort=success_off_rush', /season=2025/);
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(1500);
};
