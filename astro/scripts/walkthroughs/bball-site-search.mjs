// The header search on the basketball pages: an NBA team (Enter on the top hit), a WNBA player, a women's college
// player whose last season is not the current one (the link carries it), then a men's college game picked from the list.
// On a phone the box is in the collapsed menu, so each stop opens the menu first. Needs the Data API's basketball
// search tables (sdv-db `derived --only <league>_search_index`): without them every list reads "No results".
const STOPS = [
  { from: '/nba', type: 'lakers', to: /\/nba\/team\/1610612747$/ },
  { from: '/wnba', type: 'caitlin clark', to: /\/wnba\/players\/1642286$/ },
  { from: '/wbb', type: 'caitlin clark', to: /\/wbb\/players\/4433403\?season=2024$/ },
  { from: '/mbb', type: 'hartford', pick: 'a[href^="/mbb/game/"]', to: /\/mbb\/game\/\d+$/ },
];

export default async (page, base) => {
  for (const { from, type, pick, to } of STOPS) {
    await page.goto(base + from, { waitUntil: 'load', timeout: 60_000 });
    const menu = page.locator('button[data-bs-target="#navOptions"]');
    if (await menu.isVisible()) {
      await menu.click();
      await page.locator('#navOptions.show').waitFor({ state: 'visible', timeout: 5000 });
    }
    // the box does nothing until the island hydrates (client:idle)
    await page.waitForFunction(() => !document.querySelector('#site-search astro-island[ssr]'), null, { timeout: 15_000 });
    const box = page.locator('#site-search-input');
    await box.click();
    await box.pressSequentially(type, { delay: 90 });
    const hit = page.locator('#site-search-results').locator(pick ?? 'a[role="option"]').first();
    await hit.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(1500);
    if (pick) await hit.click();
    else await box.press('Enter');
    await page.waitForURL(to, { timeout: 30_000, waitUntil: 'load' });
    await page.waitForTimeout(1200);
  }
};
