// ACC-2026-0620 ('leaderboard-class-filter', on): on the 2025 college passing board pick Freshmen in the Class select,
// then go back to every class. Then open the 2019 board: there is no Class select, and an old `?class=` link says why
// and leads to the full board.
const classSelect = (page) => page.locator('#lb-class');

export default async (page, base) => {
  await page.goto(base + '/year/2025/players/passing', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await classSelect(page).count()) !== 1) throw new Error('no Class select on the 2025 passing board');
  await Promise.all([page.waitForURL(/class=fr/, { timeout: 60_000 }), classSelect(page).selectOption({ label: 'Freshmen' })]);
  await page.waitForLoadState('networkidle');
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -600);
  await Promise.all([page.waitForURL((url) => !url.searchParams.get('class'), { timeout: 60_000 }), classSelect(page).selectOption({ label: 'All classes' })]);
  await page.waitForLoadState('networkidle');
  await page.goto(base + '/year/2019/players/passing?class=sr', { waitUntil: 'networkidle', timeout: 90_000 });
  if (await classSelect(page).count()) throw new Error('the 2019 passing board offers a Class select');
  const note = page.locator('#lb-class-unavailable');
  await note.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  await Promise.all([page.waitForURL((url) => !url.searchParams.get('class'), { timeout: 60_000 }), note.locator('a').click()]);
  await page.waitForLoadState('networkidle');
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);
};
