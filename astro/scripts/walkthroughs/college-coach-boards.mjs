// College head-coach boards (NM-0408): /mbb/coaches (careers), then the 2024-25 season and the Four Factors board, then
// /wbb/coaches for 2024-25. Behind 'bball-college-coaches' inside 'mbb' / 'wbb': pass WALKTHROUGH_COOKIE (see README.md)
// or run against a tree with the flags forced on.
export default async (page, base) => {
  const go = async (path) => {
    const res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    if (!res || !res.ok()) throw new Error(`goto ${path} failed: status ${res ? res.status() : '(no response)'}`);
    await page.waitForTimeout(1200);
  };
  const pick = async (id, label, url) => {
    const sel = page.locator(`#${id}`);
    const value = await sel.locator('option', { hasText: label }).first().getAttribute('value');
    await Promise.all([page.waitForURL(url), sel.selectOption(value)]);
    await page.waitForTimeout(1200);
  };
  await go('/mbb/coaches');
  await pick('coach-season', '2024-25', /season=2025/);
  await pick('coach-board', 'Four Factors', /board=four-factors/);
  await go('/wbb/coaches?season=2025');
};
