// The expanded header used to push search off-screen between Bootstrap's sm and lg breakpoints.
// Check the real controls on both sides of md, including the open menus at the right edge.
export default async (page, base) => {
  const response = await page.goto(base + '/glossary', { waitUntil: 'networkidle' });
  if (!response?.ok()) throw new Error('Could not load the glossary header');
  await page.evaluate(() => document.fonts.ready);

  const nav = page.locator('#navOptions');
  const tools = nav.getByRole('button', { name: 'Tools', exact: true });
  const search = nav.getByRole('button', { name: 'Open search' });
  const check = async (element, label) => {
    await element.waitFor({ state: 'visible' });
    const box = await element.boundingBox();
    const { width } = page.viewportSize();
    if (!box || box.x < 0 || box.x + box.width > width + 1) {
      throw new Error(`${label} outside the ${width}px viewport`);
    }
  };

  for (const width of [576, 767, 768, 991]) {
    await page.setViewportSize({ width, height: 800 });
    await check(search, 'Search button');
    await tools.click();
    await check(nav.locator('ul.dropdown-menu.show'), 'Tools menu');
    await page.keyboard.press('Escape');
    await search.click();
    await check(nav.locator('#site-search-form'), 'Search panel');
    await page.keyboard.press('Escape');
  }
};
