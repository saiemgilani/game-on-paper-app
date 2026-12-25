// The special teams board (ACC-2026-0493, 'special-teams-board'), college then NFL: open it from the team category menu, then
// sort it by the punt column. Pass WALKTHROUGH_COOKIE for the preview flag (see README.md); the evidence build forces it on.
export default async (page, base) => {
  for (const prefix of ['', '/nfl']) {
    await page.goto(`${base}${prefix}/year/2025/teams/differential`, { waitUntil: 'networkidle', timeout: 90_000 });
    // the menus are a client:idle island; a change before it hydrates does nothing
    const menus = page.locator('astro-island:not([ssr]) form select');
    await menus.first().waitFor({ state: 'attached', timeout: 30_000 });
    const category = menus.filter({ has: page.locator('option[value="special-teams"]') }).first();
    await Promise.all([page.waitForURL(/\/teams\/special-teams/, { timeout: 60_000 }), category.selectOption('special-teams')]);
    await page.waitForLoadState('networkidle');
    const first = page.locator('table tbody tr').first();
    await first.waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForTimeout(1500);
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(1200);
    await page.mouse.wheel(0, -900);
    await page.goto(`${base}${prefix}/year/2025/teams/special-teams?sort=punt_epa_edge`, { waitUntil: 'networkidle', timeout: 90_000 });
    await first.waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForTimeout(1500);
  }
};
