// The NFL team-season page's Rating Trajectory and Passing Direction panels (ACC-2026-0361): Kansas City 2026, turn on
// "Show league rank", open "Every week", then the Passing Direction side select (Defense, back to Offense).
// 'nfl-rating-trajectory' is 'on' (NM-0397) and 'nfl-pass-direction' is 'preview'; the evidence builds force preview
// flags on, so the clean URL renders both there. A panel the Data API gives no rows for is skipped, and the flow says so.
export default async (page, base) => {
  const path = '/nfl/year/2026/team/12';
  const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
  const trajectory = page.locator('#rating-trajectory');
  if (await trajectory.count()) {
    await trajectory.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await trajectory.locator('label[for="rating-trajectory-rank"]').click();
    await page.waitForTimeout(2000);
    await trajectory.locator('summary').click();
    await page.waitForTimeout(2000);
  } else console.log('no Rating Trajectory panel: nfl/ratings_weekly not served or the flag is off');
  const direction = page.locator('#pass-direction-panel');
  if (await direction.count()) {
    await direction.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
    await page.selectOption('#pass-direction-side', 'def');
    await page.waitForTimeout(2500);
    await page.selectOption('#pass-direction-side', 'off');
    await page.waitForTimeout(1500);
  } else console.log('no Passing Direction panel: flag off or no espn_pbp rows');
};
