// ACC-2026-0092 ('leaderboard-conference-filter', preview; the evidence build forces it on): on the 2024 passing
// board pick Pac-12 in the one Conference or Power / Group select (Washington State and Oregon State only), then
// Group of 6 in the same select (the conference clears), then switch the metric and check the filter is kept. Last,
// the 2024 team board filtered to Power 4.
const island = (page) => page.locator('astro-island:not([ssr]) form select');

async function ready(page) {
  // the dropdowns are a client:idle island; a change before it hydrates does nothing
  await island(page).first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
}

export default async (page, base) => {
  await page.goto(base + '/year/2024/players/passing', { waitUntil: 'networkidle', timeout: 90_000 });
  await ready(page);
  const filter = () => page.locator('select[aria-label="Conference or Power / Group"]');
  if ((await filter().count()) !== 1) throw new Error('no Conference or Power / Group select on the CFB passing board');
  await Promise.all([page.waitForURL(/conference=pac-12/, { timeout: 60_000 }), filter().selectOption('conference:pac-12')]);
  await page.waitForLoadState('networkidle');
  await ready(page);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -600);
  await Promise.all([page.waitForURL(/tier=g6/, { timeout: 60_000 }), filter().selectOption('tier:g6')]);
  await page.waitForLoadState('networkidle');
  if (page.url().includes('conference=')) throw new Error('picking a tier did not clear the conference');
  await ready(page);
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -1200);
  // a metric switch keeps the filter
  await Promise.all([page.waitForURL(/sort=TEPA.*tier=g6/, { timeout: 60_000 }), island(page).nth(2).selectOption('TEPA')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
  await page.goto(base + '/year/2024/teams/differential?tier=p4', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, 1500);
  await page.waitForTimeout(1500);
};
