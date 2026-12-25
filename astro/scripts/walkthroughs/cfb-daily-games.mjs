// College football's daily games ('cfb-daily-games'). The evidence build forces every 'preview' flag on. Play each of the four games to its
// end, reload (the moves are still there), then open yesterday's games, which start unplayed.
export default async (page, base) => {
  const box = page.locator('#daily-games');
  const tab = (name) => box.getByRole('group', { name: 'Game' }).getByRole('button', { name }).click();
  const pick = async (list, i) => { await box.locator(list).getByRole('button').nth(i).click(); await page.waitForTimeout(300); };
  await page.goto(`${base}/play`, { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('#daily-games[data-ready]').waitFor();
  for (let i = 0; i < 5; i++) await pick('#resume-question', i % 2);
  await page.locator('#resume-result').filter({ hasText: /You got \d of 5/ }).waitFor();
  await page.waitForTimeout(1500);
  await tab('Higher or lower');
  for (let i = 0; i < 10; i++) await pick('#higher-question', i % 2);
  await page.locator('#higher-result').filter({ hasText: /You got \d+ of 10/ }).waitFor();
  await page.waitForTimeout(1500);
  await tab('Guess the player');
  // type two letters and take the first name offered, until the guesses run out or one is right
  while (await page.locator('#player-guess').count()) {
    for (const letters of ['an', 'ja', 'da', 'ma', 'el', 'on', 'er', 'ar']) {
      await page.locator('#player-guess').fill(letters);
      const first = box.locator('.name-search .found').first();
      if (await first.count()) { await page.waitForTimeout(250); await first.click(); break; }
    }
  }
  await page.locator('#player-result').filter({ hasText: /It was|You got it/ }).waitFor();
  await page.waitForTimeout(1500);
  await tab('Pick the top four');
  for (let i = 0; i < 4; i++) { await box.locator('#four-teams button:enabled').first().click(); await page.waitForTimeout(400); }
  const four = await page.locator('#four-result').filter({ hasText: /You got \d of 4/ }).innerText();
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#daily-games[data-ready]').waitFor();
  await tab('Pick the top four');
  if ((await page.locator('#four-result').innerText()) !== four) throw new Error('the reload lost the moves');
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/\?.*date=/, { timeout: 90_000 }), page.getByRole('link', { name: "Play yesterday's" }).click()]);
  await page.locator('#resume-question').waitFor();
  await page.waitForTimeout(1500);
};
