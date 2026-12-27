// Bracket simulator ('bball-bracket-picker'), men's college. The evidence build forces every 'preview' flag on. Open it from the bracketology
// page, pick two games, simulate the rest twice (the picks stay), open the shared link afresh, then fill in the favorites.
export default async (page, base) => {
  await page.goto(base + '/mbb/bracketology', { waitUntil: 'networkidle', timeout: 90_000 });
  await Promise.all([page.waitForURL((u) => u.pathname === '/mbb/bracketology/pick', { timeout: 90_000 }), page.getByRole('link', { name: 'Fill in or simulate this bracket' }).click()]);
  const ready = () => page.locator('#bracket-sim[data-ready]').waitFor();
  const part = (name) => page.locator('#bracket-sim').getByRole('button', { name, exact: true }).click();
  await ready();
  await part('Region 1');
  // the first round's second and fourth games: 67 games in a 68-team field, 75 in a 76-team one
  await page.locator('[data-game]').nth(1).locator('.sim-slot').nth(1).click();
  await page.locator('[data-game]').nth(3).locator('.sim-slot').nth(0).click();
  await page.getByText(/You picked 2 of (67|75) games/).waitFor();
  await page.waitForTimeout(1200);
  for (let i = 0; i < 2; i++) {
    await page.locator('#sim-run').click();
    await page.getByText('In this simulation').waitFor();
    if (!(await page.locator('#sim-summary').innerText()).includes('You picked 2 of ')) throw new Error('the simulation changed the picks');
    await page.waitForTimeout(1200);
  }
  await part('Final Four');
  await page.waitForTimeout(1500);
  const summary = await page.locator('#sim-summary').innerText();
  await page.goto(page.url(), { waitUntil: 'networkidle', timeout: 90_000 });
  await ready();
  if ((await page.locator('#sim-summary').innerText()) !== summary) throw new Error('the link did not bring the bracket back');
  await page.locator('#sim-favorites').click();
  await page.getByText(/You picked (67 of 67|75 of 75) games/).waitFor();
  await part('Region 1');
  await page.waitForTimeout(2000);
};
