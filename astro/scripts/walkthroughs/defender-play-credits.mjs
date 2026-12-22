// Forced fumbles and fumble recoveries on the Defense lines ('defender-play-credits', ACC-2026-0276): open a final,
// expand both teams' player sections and stop on each Defense heading and the first line that carries one.
export default async (page, base) => {
  await page.goto(base + '/nfl/game/401671789', { waitUntil: 'networkidle', timeout: 90_000 });
  let credited = 0;
  for (const id of ['away-stats-panel', 'home-stats-panel']) {
    const toggle = page.locator(`a[data-bs-toggle="collapse"][href="#${id}"]`);
    if ((await toggle.count()) !== 1) throw new Error(`expected one toggle for #${id}, found ${await toggle.count()}`);
    // a phone shows one team at a time ('game-phone-layout'): its team button switches and opens the section
    const team = page.locator(`[data-gp-team="${id.split('-')[0]}"]:visible`).first();
    if (!(await toggle.isVisible())) await team.click();
    await toggle.scrollIntoViewIfNeeded();
    if (!(await page.locator(`#${id}`).isVisible())) await toggle.click();
    await page.locator(`#${id}`).waitFor({ state: 'visible', timeout: 5000 });
    const heading = page.locator(`#${id} [data-flag="defender-play-credits"]:visible`).first();
    await heading.waitFor({ timeout: 5000 });
    await heading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    const line = page.locator(`#${id} tr:visible`, { hasText: /, \d+ F[FR]\b/ }).first();
    if (await line.count()) { credited++; await line.scrollIntoViewIfNeeded(); await page.waitForTimeout(1500); }
  }
  // the flow exists to show a credit: none on either team is a failed recording, not a skip
  if (!credited) throw new Error('no forced fumble or recovery on either Defense list');
};
