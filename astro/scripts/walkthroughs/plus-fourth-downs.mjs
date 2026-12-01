// The fourth-down decision history ('gop-plus', preview; needs a Plus or Pro sign-in, or it lands on the Plus card on
// /pricing): pick a team and season, then narrow to the calls that went against the bot, most WP left first.
export default async (page, base) => {
  await page.goto(base + '/plus/fourth-downs?season=2025', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!page.url().includes('/plus/fourth-downs')) {
    // not signed in: the walkthrough records the Plus card instead
    await page.locator('#plus').scrollIntoViewIfNeeded();
    await page.waitForTimeout(2500);
    return;
  }
  await page.selectOption('#fd-team', { index: 1 });
  await Promise.all([page.waitForURL(/team=/), page.click('#fourth-down-form button[type=submit]')]);
  await page.waitForTimeout(1200);
  await page.selectOption('#fd-verdict', 'disagree');
  await page.selectOption('#fd-sort', 'cost');
  await Promise.all([page.waitForURL(/verdict=disagree/), page.click('#fourth-down-form button[type=submit]')]);
  await page.waitForTimeout(2500);
};
