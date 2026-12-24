// The projection of any two teams ('bball-matchup-projection') on the NBA team compare page, Brooklyn and Boston in 2025-26. The
// evidence build forces every 'preview' flag on. Move the game to a neutral floor, then to Boston: the margin moves each time.
export default async (page, base) => {
  await page.goto(base + '/nba/teams/compare?ids=1610612751,1610612738&season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const box = page.locator('#matchup-projection');
  const margin = async () => {
    await box.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    return (await box.locator('[data-step="margin"] td').innerText()).trim();
  };
  const seen = [await margin()];
  for (const venue of ['neutral', 'away']) {
    await Promise.all([page.waitForURL((u) => u.searchParams.get('venue') === venue, { timeout: 90_000, waitUntil: 'commit' }), box.locator(`a[href*="venue=${venue}"]`).click()]);
    await page.waitForLoadState('networkidle');
    seen.push(await margin());
  }
  if (new Set(seen).size !== 3) throw new Error(`the margin did not move with the venue: ${seen.join(', ')}`);
};
