// Daily mini games ('bball-mini-games'), NBA. The evidence build forces every 'preview' flag on. Play each of the four games to its end, reload
// (the moves are still there), then open yesterday's games, which start unplayed.
export default async (page, base) => {
  const box = page.locator('#mini-games');
  const open = async (href) => { await page.goto(base + href, { waitUntil: 'networkidle', timeout: 90_000 }); await page.locator('#mini-games[data-ready]').waitFor(); };
  const tab = (name) => box.getByRole('group', { name: 'Game' }).getByRole('button', { name }).click();
  // type two letters and take the first name offered: vowels first, so a short list still answers
  const guess = async (id) => {
    for (const letters of ['an', 'ja', 'da', 'ma', 'el', 'on', 'er', 'ar']) {
      await page.locator(id).fill(letters);
      const first = box.locator('.name-search .found').first();
      if (await first.count()) { await page.waitForTimeout(250); const name = await first.innerText(); await first.click(); return name; }
    }
    throw new Error(`no name offered in ${id}`);
  };
  await open('/nba/play');
  while (await page.locator('#mystery-guess').count()) await guess('#mystery-guess');
  await page.locator('#mystery-result').filter({ hasText: /It was|You got it/ }).waitFor();
  await page.waitForTimeout(1500);
  await tab('Over or under');
  for (let i = 0; i < 10; i++) { await box.getByRole('button', { name: i % 3 ? 'Over' : 'Under', exact: true }).click(); await page.waitForTimeout(250); }
  await page.locator('#ou-result').filter({ hasText: /You got \d+ of 10/ }).waitFor();
  await page.waitForTimeout(1500);
  await tab('Fill the grid');
  // the first square is asked twice, so a wrong name is off its list the second time
  for (let i = 0; i < 9; i++) {
    const squares = page.locator('#grid-table button.square');
    await squares.nth(Math.max(0, i - 1) % await squares.count()).click();
    const name = await guess('#grid-guess'), said = await page.locator('#grid-result').innerText();
    if (i < 8 && !said.includes(`: ${name}.`)) throw new Error(`pressed ${name}, the page says ${said}`);
  }
  await page.locator('#grid-result').filter({ hasText: /You filled \d of 9/ }).waitFor();
  await page.waitForTimeout(1500);
  await tab('Perfect five');
  for (let i = 0; i < 5; i++) {
    await page.locator('#five-team').getByRole('group', { name: 'Players' }).getByRole('button').first().click();
    await page.locator('#five-team').getByRole('group', { name: 'Stat' }).getByRole('button').first().click();
    await page.waitForTimeout(400);
  }
  const five = await page.locator('#five-result').filter({ hasText: /You scored \d+/ }).innerText();
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#mini-games[data-ready]').waitFor();
  await tab('Perfect five');
  if ((await page.locator('#five-result').innerText()) !== five) throw new Error('the reload lost the moves');
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/\?.*date=/, { timeout: 90_000 }), page.getByRole('link', { name: "Play yesterday's" }).click()]);
  await page.locator('#mystery-guess').waitFor();
  await page.waitForTimeout(1500);
};
