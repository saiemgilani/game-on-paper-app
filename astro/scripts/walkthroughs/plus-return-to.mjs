// Plus links and the return-to cookie, once 'gop-plus' is on. The PR evidence build leaves 'gop-plus' at preview
// (lighthouse-compare.mjs turns it on only when named with --flags, as flag-evidence.yml can), so there the select has
// no marker and the flow records the board as it is; with it on, every step below is checked. Signed out, the team board's
// category select marks the Plus boards "(Plus)"; picking one hits the Plus gate, which sends the reader to the Plus
// card on /pricing and remembers the board in gop_plus_next, so the sign-in that follows lands back on it. The
// sign-in itself needs a mailed link, so the flow ends on /pro/login with the cookie checked.
export default async (page, base) => {
  await page.goto(base + '/year/2025/teams/offensive', { waitUntil: 'networkidle', timeout: 90_000 });
  // the hydrated island, or the select's change handler is not there yet
  const category = page.locator('astro-island:not([ssr]) select[aria-label="Category"]');
  await category.waitFor({ state: 'visible', timeout: 15_000 });
  const label = (await category.locator('option[value="turnover-luck"]').textContent())?.trim();
  await category.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  if (label === 'Turnover Luck') return; // Plus not launched in this build: no marker, no gate
  if (label !== 'Turnover Luck (Plus)') throw new Error(`expected Turnover Luck with or without the Plus marker, got ${JSON.stringify(label)}`);
  await Promise.all([page.waitForURL(/\/pricing/, { timeout: 30_000 }), category.selectOption('turnover-luck')]);
  await page.locator('#plus').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  const next = (await page.context().cookies()).find((c) => c.name === 'gop_plus_next');
  if (!next || !decodeURIComponent(next.value).startsWith('/year/2025/teams/turnover-luck')) {
    throw new Error(`expected gop_plus_next to hold the board, got ${JSON.stringify(next?.value)}`);
  }
  await page.goto(base + '/pro/login', { waitUntil: 'networkidle', timeout: 60_000 });
  await page.locator('#pro-login-form').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(1500);
};
