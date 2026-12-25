// "Match my broadcast" on a live basketball game page (ACC-2026-0495): pick a delay in the Latest panel, reload, and the page
// waits that long behind a cover with no score. Behind 'bball-broadcast-delay' and 'bball-latest-strip': pass
// WALKTHROUGH_COOKIE (see README.md). It shows on a live game only: LATEST_GAME=/nba/game/<id> names one; without it the
// flow tries each league's scoreboard and, when nothing is live, says so and records none.
export default async (page, base) => {
  const picker = page.locator('#broadcast-delay');
  const open = async (path) => {
    const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 }).catch(() => null);
    return Boolean(res?.ok()) && (await picker.count()) > 0;
  };
  let found = process.env.LATEST_GAME ? await open(process.env.LATEST_GAME) : false;
  if (process.env.LATEST_GAME && !found) throw new Error(`${process.env.LATEST_GAME} has no broadcast delay picker: is it live, with both flags on?`);
  for (const league of process.env.LATEST_GAME ? [] : ['nba', 'mbb', 'wbb', 'wnba']) {
    if (found) break;
    await open(`/${league}/scoreboard`);
    const hrefs = (await page.locator('a.btn:has-text("Stats")').evaluateAll((as) => as.map((a) => a.getAttribute('href')))).slice(0, 3);
    for (const h of hrefs) if ((found = await open(h))) break;
  }
  if (!found) { console.log('bball-broadcast-delay: no live game found; nothing to record'); return; }
  await picker.scrollIntoViewIfNeeded();
  await picker.selectOption('15');
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const cover = page.locator('#broadcast-hold');
  await cover.waitFor({ state: 'visible', timeout: 10_000 });
  if (/ \d+ (at|\|) /.test(await page.title())) throw new Error(`the held page's title has the score in it: ${await page.title()}`);
  await cover.waitFor({ state: 'hidden', timeout: 20_000 });
  console.log('bball-broadcast-delay: held, then shown');
  await picker.scrollIntoViewIfNeeded();
  await picker.selectOption('0');
  await page.waitForTimeout(1000);
};
