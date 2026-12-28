// ACC-2026-0390: from the NFL, Tools > Data & Sources and Tools > Changelog keep the reader on the NFL (they used to
// land on the college pages, under the college header). Each step opens the Tools menu on /nfl, follows the link, and
// checks the page it lands on is the NFL's: its URL, and the header's Scoreboard link pointing at /nfl.
async function openTools(page) {
  const toggle = page.locator('button[data-bs-target="#navOptions"]');
  if (await toggle.isVisible()) {
    await toggle.click();
    await page.locator('#navOptions.show').waitFor({ state: 'visible', timeout: 5000 });
  }
  const directory = page.locator('#task-strip [data-open="Directory"]');
  if (await directory.isVisible()) await directory.click();
  else await page.locator('#navOptions a.dropdown-toggle', { hasText: 'Tools' }).click();
  await page.waitForTimeout(800);
}

async function follow(page, base, label, want) {
  const res = await page.goto(base + '/nfl', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto /nfl failed: status ${res ? res.status() : '(no response)'}`);
  await openTools(page);
  const link = page.locator('#navOptions .dropdown-menu a.dropdown-item, #task-directory a', { hasText: label });
  const href = await link.getAttribute('href');
  if (href !== want) throw new Error(`Tools > ${label} on /nfl links ${href}; want ${want}`);
  await Promise.all([page.waitForURL((u) => new URL(u).pathname === want, { timeout: 30_000 }), link.click()]);
  await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => {});
  const scoreboard = await page.locator('a.nav-link, #task-directory a', { hasText: /^Scoreboard$/ }).first().getAttribute('href');
  if (scoreboard !== '/nfl') throw new Error(`${want} renders the ${scoreboard} header; want the NFL's (/nfl)`);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);
}

export default async (page, base) => {
  await follow(page, base, 'Data & Sources', '/nfl/data-sources');
  await follow(page, base, 'Changelog', '/nfl/changelog');
};
