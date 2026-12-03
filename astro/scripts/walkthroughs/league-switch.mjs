// The league switch with all six leagues on: from the CFB scoreboard and an NBA scoreboard, the switch lists the
// other five, and its menu opens next to its button (under it on a phone, where the collapsed menu used to push it
// to the far edge of the screen). The evidence build forces every 'preview' flag on (lighthouse-compare.mjs), the
// four basketball league flags with them, so the switch here is the six-league one.
const LEAGUES = ['College Football', 'NFL', 'NBA', 'WNBA', "Men's College Basketball", "Women's College Basketball"];

async function openSwitch(page, own) {
  const toggle = page.locator('button[data-bs-target="#navOptions"]');
  if (await toggle.isVisible()) {
    await toggle.click();
    await page.locator('#navOptions.show').waitFor({ state: 'visible', timeout: 5000 });
  }
  const button = page.locator('#navOptions .league-switch');
  await button.click();
  const menu = page.locator('#navOptions form:has(.league-switch) ul.dropdown-menu');
  await menu.waitFor({ state: 'visible', timeout: 5000 });
  const names = (await menu.locator('a').allTextContents()).map((s) => s.trim());
  const want = LEAGUES.filter((l) => l !== own);
  if (names.join('|') !== want.join('|')) throw new Error(`switch on the ${own} page lists ${names.join(', ')}; want ${want.join(', ')}`);
  const b = await button.boundingBox();
  const m = await menu.boundingBox();
  const phone = page.viewportSize().width < 576;
  // on a phone the menu starts at the button's left edge; from sm up it ends at the button's right edge
  const off = phone ? Math.abs(m.x - b.x) : Math.abs(m.x + m.width - (b.x + b.width));
  if (off > 2) throw new Error(`switch menu is ${Math.round(off)}px from its button's ${phone ? 'left' : 'right'} edge on the ${own} page`);
  await page.waitForTimeout(2000);
}

export default async (page, base) => {
  const res = await page.goto(base + '/', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto / failed: status ${res ? res.status() : '(no response)'}`);
  await openSwitch(page, 'College Football');
  // follow it to the NBA, where the switch lists the other five again
  await Promise.all([page.waitForURL(/\/nba/, { timeout: 30_000 }), page.locator('#navOptions .dropdown-menu a', { hasText: /^NBA$/ }).click()]);
  await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {});
  await openSwitch(page, 'NBA');
  await page.waitForTimeout(1000);
};
