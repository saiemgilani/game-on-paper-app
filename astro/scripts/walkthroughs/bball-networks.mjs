// Who sets up whom ('bball-networks'; the evidence build forces every 'preview' flag on): pick a team on the NBA page, read the grid of passers and
// scorers, open the rest of the pairs, then look at last season. A failed read answers 503, which fails the walkthrough.
const grid = async (page) => {
  const rows = await page.locator('#networks-grid tbody tr').count();
  if (rows) {
    const squares = await page.locator('#networks-grid tbody rect').count();
    if (squares !== rows * (rows - 1)) throw new Error(`${rows} players but ${squares} squares`);
  } else if (!(await page.locator('#networks-none').count())) throw new Error('neither a grid nor the empty note rendered');
  return rows;
};

export default async (page, base) => {
  await page.goto(base + '/nba/teams/networks', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/team=1610612760/, { timeout: 60_000 }), page.selectOption('#networks-team', { label: 'Oklahoma City Thunder' })]);
  await page.waitForLoadState('networkidle');
  if (await grid(page)) {
    await page.waitForTimeout(2000);
    await page.locator('#networks-pairs').scrollIntoViewIfNeeded();
    await page.locator('#networks details summary').click();
    await page.waitForTimeout(1500);
  }
  const before = await page.locator('#networks-season option').nth(1).textContent();
  await Promise.all([page.waitForURL(/season=/, { timeout: 60_000 }), page.selectOption('#networks-season', { label: before.trim() })]);
  await page.waitForLoadState('networkidle');
  if (!(await grid(page))) throw new Error(`no grid for ${before}`);
  await page.waitForTimeout(2000);
};
