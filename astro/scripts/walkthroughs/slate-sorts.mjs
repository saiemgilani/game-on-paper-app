// CFB scoreboard sorts (TFD-3): / in its live-first order, then each sort from the #slate-sort row (closest projected
// margin, closest win %, game quality) and back to live first. Behind 'slate-sorts': pass WALKTHROUGH_COOKIE (see
// README.md) or run against a tree with the flags forced on. With the cookie the flow starts on the uncacheable /preview
// surface, so an edge-cached public scoreboard is never what it records.
const pre = process.env.WALKTHROUGH_COOKIE ? '/preview' : '';
export default async (page, base) => {
  const res = await page.goto(`${base}${pre}/`, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto / failed: status ${res ? res.status() : '(no response)'}`);
  await page.waitForTimeout(1200);
  for (const [label, sort] of [['Closest projected margin', 'margin'], ['Closest win %', 'wp'], ['Game quality', 'quality']]) {
    await Promise.all([page.waitForURL(new RegExp(`sort=${sort}`)), page.locator('#slate-sort').getByRole('link', { name: label }).click()]);
    await page.waitForTimeout(1500);
  }
  await Promise.all([page.waitForURL((u) => !u.search.includes('sort=')), page.locator('#slate-sort').getByRole('link', { name: 'Live first' }).click()]);
  await page.waitForTimeout(1200);
};
