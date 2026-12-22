// The fourth-down decision history ('gop-plus', preview; needs a Plus or Pro sign-in, or it lands on the Plus card on
// /pricing): pick a team and season, then narrow to the calls that went against the bot, most WP left first.
export default async (page, base) => {
  const path = base + '/plus/fourth-downs';
  const session = (await page.context().cookies(path)).some(cookie => cookie.name === 'gop_pro');
  const board = await page.goto(path + '?season=2025', { waitUntil: 'networkidle', timeout: 90_000 });
  if (new URL(page.url()).pathname !== new URL(path).pathname) {
    // The pricing card is evidence for the guest journey only.
    if (session || !page.url().endsWith('/pricing#plus')) throw new Error('Unexpected fourth-down redirect');
    await page.locator('#plus').scrollIntoViewIfNeeded();
    await page.waitForTimeout(2500);
    return;
  }
  if (!session || board.status() !== 200 || !board.headers()['cache-control']?.includes('no-store')) {
    throw new Error('Expected a signed-in, uncached fourth-down board');
  }
  await page.selectOption('#fd-team', { index: 1 });
  await Promise.all([page.waitForURL(/team=/), page.click('#fourth-down-form button[type=submit]')]);
  await page.waitForTimeout(1200);
  await page.selectOption('#fd-verdict', 'disagree');
  await page.selectOption('#fd-sort', 'cost');
  await Promise.all([page.waitForURL(/verdict=disagree/), page.click('#fourth-down-form button[type=submit]')]);
  await page.waitForTimeout(2500);

  if (await page.locator('#fd-league').count()) {
    const nfl = await page.goto(path + '?league=nfl&season=2025', { waitUntil: 'networkidle', timeout: 90_000 });
    const teams = page.locator('#fourth-down-board tbody tr');
    if (!nfl.headers()['cache-control']?.includes('no-store') || await teams.count() !== 32) {
      throw new Error('Expected all 32 teams on the private 2025 NFL board');
    }
    const kc = teams.filter({ hasText: 'Kansas City Chiefs' });
    const total = Number(await kc.locator('td').nth(1).innerText());
    await Promise.all([page.waitForURL(/team=12(?:&|$)/), kc.locator('a').click()]);
    const decisions = page.locator('#fourth-down-table tbody tr');
    if (!total || await decisions.count() !== total) throw new Error('Kansas City decision count differs from board');
    await page.selectOption('#fd-verdict', 'disagree');
    await Promise.all([page.waitForURL(/verdict=disagree/), page.click('#fourth-down-form button[type=submit]')]);
    const filtered = await decisions.count();
    if (!filtered || filtered >= total || new URL(page.url()).pathname !== new URL(path).pathname) {
      throw new Error('Expected a filtered Kansas City decision history on the original surface');
    }
  }
};
