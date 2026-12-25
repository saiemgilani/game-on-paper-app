// One button for every panel ('panel-toggle-all'), then the past seasons most like a team's ('similar-team-seasons'): a football game's
// panels opened and closed at once, one closed by hand, and the closest match opened from a team's season. The evidence build forces
// every 'preview' flag on.
export default async (page, base) => {
  const button = page.locator('[data-panel-toggle-all]');
  const closed = () => page.locator('.panel-group .toggle-link[data-bs-toggle="collapse"][aria-expanded="false"]').count();
  const says = async (text) => { if ((await button.innerText()).trim() !== text) throw new Error(`the button says "${await button.innerText()}", not "${text}"`); };
  await page.goto(base + '/game/401628333', { waitUntil: 'load', timeout: 90_000 });
  await button.waitFor();
  await says('Open all');
  await page.waitForTimeout(1200);
  await button.click();
  await says('Close all');
  if (await closed()) throw new Error('a panel stayed closed');
  await page.locator('#scoring-plays').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await page.locator('.toggle-link[href="#scoring-plays"]').click();
  await page.waitForTimeout(1000);
  await says('Open all');
  await button.click();
  await says('Close all');
  await page.waitForTimeout(1000);
  await button.click();
  await says('Open all');
  await page.waitForTimeout(1200);
  await page.goto(base + '/year/2025/team/61', { waitUntil: 'load', timeout: 90_000 });
  const similar = page.locator('[data-flag="similar-team-seasons"]');
  await similar.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  const from = page.url();
  await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), similar.locator('tbody a[href*="/year/"]').first().click()]);
  await page.waitForTimeout(1500);
};
