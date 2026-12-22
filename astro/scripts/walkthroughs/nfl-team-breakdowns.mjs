// The NFL season team page's Team Breakdowns and Special Teams panels ('nfl-team-breakdowns' and
// 'nfl-special-teams-phase', ACC-2026-0362): read each, then collapse and reopen it. Needs the Data API to serve
// /v1/nfl/adjusted_breakdowns and /v1/nfl/special_teams_phase.
export default async (page, base) => {
  await page.goto(base + '/nfl/year/2025/team/12', { waitUntil: 'networkidle', timeout: 90_000 });
  for (const id of ['team-breakdowns', 'special-teams-phase']) {
    const toggle = page.locator(`a[data-bs-toggle="collapse"][href="#${id}"]`);
    if ((await toggle.count()) !== 1) throw new Error(`expected one toggle for #${id}, found ${await toggle.count()}`);
    await toggle.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
    await toggle.click();
    await page.locator(`#${id}`).waitFor({ state: 'hidden', timeout: 5000 });
    await page.waitForTimeout(800);
    await toggle.click();
    await page.locator(`#${id}`).waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(1200);
  }
};
