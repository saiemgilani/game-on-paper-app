// The college football team-season page's Schedule panel (CFBE-3): Georgia 2026, scroll the finals and the game still to
// play, then follow that game's link to its pregame page. The 'cfb-projected-schedule' flag is 'preview'; the evidence
// builds force preview flags on, so the clean URL renders it there. With no rating for the team the page renders as
// today and this flow says so.
export default async (page, base) => {
  const path = '/year/2026/team/61';
  const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
  const panel = page.locator('#projected-schedule');
  if (!(await panel.count())) { console.log('no Schedule panel: no season rating for the team or the flag is off'); return; }
  await panel.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  const left = panel.locator('#projected-schedule-remaining');
  if (await left.count()) {
    await left.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
    await left.locator('tbody a').first().click();
    await page.waitForLoadState('networkidle', { timeout: 90_000 });
    await page.waitForTimeout(2000);
  }
};
