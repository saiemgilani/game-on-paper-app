// The NFL season team page's Play Tendencies panel ('nfl-team-tendencies', ACC-2026-0486): read Kansas City 2025's six
// rows, collapse and reopen the panel, then open 2006, which has no FTN charting and so three rows. Needs the Data API to
// serve /v1/nfl/pbp and /v1/nfl/ftn_charting.
export default async (page, base) => {
  for (const [season, rows] of [[2025, 6], [2006, 3]]) {
    const path = `/nfl/year/${season}/team/12`;
    const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
    const toggle = page.locator('a[data-bs-toggle="collapse"][href="#play-tendencies"]');
    if ((await toggle.count()) !== 1) throw new Error(`expected one Play Tendencies toggle on ${path}, found ${await toggle.count()}`);
    const found = await page.locator('#play-tendencies tr[data-tendency]').count();
    if (found !== rows) throw new Error(`expected ${rows} tendencies on ${path}, found ${found}`);
    await toggle.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2500);
    if (season !== 2025) continue;
    await toggle.click();
    await page.locator('#play-tendencies').waitFor({ state: 'hidden', timeout: 5000 });
    await page.waitForTimeout(800);
    await toggle.click();
    await page.locator('#play-tendencies').waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(1500);
  }
};
