// The college football team-season page's Rating Trajectory panel (CFBE-4): Alabama 2026, then turn on "Show national
// rank" and open "Every week". The 'cfb-rating-trajectory' flag is 'preview'; the evidence builds force preview flags on,
// so the clean URL renders it there. Without the ratings_weekly table in the Data API the page renders as today and this
// flow says so.
export default async (page, base) => {
  const path = '/year/2026/team/333';
  const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
  const panel = page.locator('#rating-trajectory');
  if (!(await panel.count())) { console.log('no Rating Trajectory panel: ratings_weekly not served or the flag is off'); return; }
  await panel.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await panel.locator('label[for="rating-trajectory-rank"]').click();
  await page.waitForTimeout(2000);
  await panel.locator('summary').click();
  await page.waitForTimeout(2000);
};
