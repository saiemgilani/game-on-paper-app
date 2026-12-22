// ACC-2026-0181: the Plus links outside the gate (plus-return-to.mjs covers the gate from a team board), once 'gop-plus' is
// on. The PR evidence build leaves it at preview, so there the menu has no mark and the flow records the board as it is.
// With it on: the player board menu's "All-Time (Plus)"; a gated search, remembered with its query; "GoP Plus" on a
// changelog page, which replaces the remembered page; and /account signed out, which returns to itself. The sign-in needs
// an emailed link, so each step checks the cookie it reads (utils/plus.ts PLUS_NEXT_COOKIE).
export default async (page, base) => {
  const remembered = async () => {
    const c = (await page.context().cookies(base)).find((x) => x.name === 'gop_plus_next');
    return c ? decodeURIComponent(c.value) : null;
  };
  const expectPage = async (want, step) => {
    const got = await remembered();
    if (got !== want) throw new Error(`${step}: remembered ${got}, not ${want}`);
  };

  await page.goto(base + '/year/2025/players/passing', { waitUntil: 'networkidle', timeout: 90_000 });
  const label = (await page.locator('option[value="all-time"]').first().textContent())?.trim();
  await page.waitForTimeout(1500);
  if (label === 'All-Time') return; // Plus not launched in this build: no mark, no gate
  if (label !== 'All-Time (Plus)') throw new Error(`expected All-Time with or without the Plus mark, got ${JSON.stringify(label)}`);

  await page.goto(base + '/search/seasons?pass_yards=3000', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!page.url().includes('/pricing')) throw new Error(`the gated page did not send to pricing: ${page.url()}`);
  await expectPage('/search/seasons?pass_yards=3000', 'the gate');
  await page.waitForTimeout(1500);

  await page.goto(base + '/changelog/2026-12-01', { waitUntil: 'networkidle', timeout: 90_000 });
  const link = page.locator('a[data-plus-return]').first();
  await link.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1000);
  await link.click();
  await page.waitForURL(/\/pricing/);
  await expectPage('/changelog/2026-12-01', 'the page link');
  await page.waitForTimeout(1500);

  await page.goto(base + '/account', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForSelector('#pro-login-form');
  await expectPage('/account', 'the account page');
  await page.waitForTimeout(1500);
};
