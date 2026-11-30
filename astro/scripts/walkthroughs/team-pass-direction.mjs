// The college football team-season page's Passing Direction panel: Alabama 2026, Offense, then Defense from the side
// select. 'team-pass-direction' is on, so the clean URL renders the panel. Without a pbp read the page has no panel
// and this flow says so.
export default async (page, base) => {
  const path = '/year/2026/team/333';
  const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
  const panel = page.locator('#pass-direction-panel');
  if (!(await panel.count())) { console.log('no Passing Direction panel: flag off or no pbp rows'); return; }
  await panel.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  await page.selectOption('#pass-direction-side', 'def');
  await page.waitForTimeout(2500);
  await page.selectOption('#pass-direction-side', 'off');
  await page.waitForTimeout(1500);
};
