// The expanded header used to push search off-screen between Bootstrap's sm and lg breakpoints.
// Check the real controls on both sides of md, including the open menus at the right edge.
export default async (page, base) => {
  const response = await page.goto(base + '/glossary', { waitUntil: 'networkidle' });
  if (!response?.ok()) throw new Error('Could not load the glossary header');
  await page.evaluate(() => document.fonts.ready);

  const nav = page.locator('#navOptions');
  await nav.locator('#site-search astro-island:not([ssr])').waitFor({ state: 'attached' });
  const directory = nav.locator('#task-strip [data-open="Directory"]');
  const enhanced = await directory.isVisible();
  const tools = enhanced ? directory : nav.getByRole('button', { name: 'Tools', exact: true });
  const search = nav.getByRole('button', { name: 'Open search' });
  const check = async (element, label) => {
    await element.waitFor({ state: 'visible' });
    const box = await element.boundingBox();
    const { width } = page.viewportSize();
    if (!box || box.x < 0 || box.x + box.width > width + 1) {
      throw new Error(`${label} outside the ${width}px viewport`);
    }
    return box;
  };

  for (const width of [576, 767, 768, 991]) {
    await page.setViewportSize({ width, height: 800 });
    const brand = await check(page.locator('header .blog-header-logo'), 'Brand');
    const controls = [await check(search, 'Search button')];
    const league = nav.locator('.league-switch');
    if (await league.count()) controls.push(await check(league, 'League switch'));
    for (const box of controls) {
      if (box.y >= brand.y + brand.height || box.y + box.height <= brand.y) {
        throw new Error(`Header controls left the brand row at ${width}px`);
      }
    }
    await check(tools, 'Tools button');
    await tools.click();
    await check(nav.locator(enhanced ? '#task-directory' : 'ul.dropdown-menu.show'), 'Tools menu');
    await page.keyboard.press('Escape');
    await search.click();
    await check(nav.locator('#site-search-form'), 'Search panel');
    await page.keyboard.press('Escape');
  }
};
