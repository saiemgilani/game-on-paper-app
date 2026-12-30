// The stadium map ('cfb-stadiums'): a dot names itself on hover, on a tap and from the keyboard.
export default async (page, base) => {
  await page.goto(`${base}/stadiums`, { waitUntil: 'networkidle', timeout: 90_000 });
  // the script takes the dots' own titles, so the label is ready once they are gone
  await page.waitForFunction(() => document.querySelector('#stadiums-map') && !document.querySelector('#stadiums-map title'));
  const label = page.locator('#stadiums-label');
  const dots = page.locator('#stadiums-map circle');
  await page.locator('#stadiums-map').scrollIntoViewIfNeeded();
  for (const i of [0, 20, 60, 100]) {
    const box = await dots.nth(i).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 15 });
    await page.waitForTimeout(900);
    if (!(await label.isVisible())) throw new Error(`dot ${i} shows no label`);
  }
  await page.mouse.move(2, 2);
  // the menus sit under the map, so the map is the stop before them
  await page.locator('#stadiums-conference').focus();
  await page.keyboard.press('Shift+Tab');
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(900);
    await page.keyboard.press('ArrowRight');
  }
  if (!(await label.isVisible())) throw new Error('the arrow keys show no label');
  await page.waitForTimeout(900);
  const all = await dots.count();
  await Promise.all([page.waitForURL(/conference=/), page.locator('#stadiums-conference').selectOption({ index: 1 })]);
  await page.waitForLoadState('networkidle');
  if ((await dots.count()) >= all) throw new Error('a conference leaves every dot on the map');
  if (await page.evaluate(() => window.scrollY > 0)) throw new Error('a conference does not load at the map');
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/sort=/), page.locator('#stadiums-sort').selectOption({ index: 1 })]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
};
