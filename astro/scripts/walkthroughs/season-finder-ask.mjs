// The question box on the season finders ('season-finder-ask'; the evidence build forces every 'preview' flag on): ask for college
// quarterbacks, change a value in the form it filled in, ask about NFL teams from the college player page, then ask something it can't answer.
const ask = async (page, text, url) => {
  await page.fill('#season-finder-question', text);
  await page.waitForTimeout(800);
  await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.click('#season-finder-ask button[type="submit"]')]);
  await page.waitForLoadState('networkidle');
};
const rows = (page) => page.locator('#season-finder-table tbody tr').count();
export default async (page, base) => {
  await page.goto(base + '/search/seasons', { waitUntil: 'networkidle', timeout: 90_000 });
  await ask(page, 'quarterbacks with 4,000 yards and under 10 interceptions since 2015', /ask=/);
  if (!(await rows(page))) throw new Error('the question found no seasons');
  if ((await page.inputValue('input[name="val1"]')) !== '4000') throw new Error('the form was not filled in');
  await page.waitForTimeout(1500);
  await page.fill('input[name="val1"]', '4500');
  await Promise.all([page.waitForURL(/val1=4500/, { timeout: 60_000 }), page.click('#season-finder-form button[type="submit"]')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);

  await ask(page, 'best NFL defenses since 2015', /\/nfl\/search\/team-seasons\?ask=/);
  if (!(await rows(page))) throw new Error('the NFL team question found no seasons');
  await page.locator('#season-finder-summary').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  await ask(page, 'who won the Super Bowl', /Super/);
  if (!(await page.locator('#season-finder-ask-none').count())) throw new Error('an unanswerable question was not said to be one');
  await page.waitForTimeout(1500);
};
