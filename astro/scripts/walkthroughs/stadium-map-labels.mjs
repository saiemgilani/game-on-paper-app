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
  await page.locator('#stadiums-sort').focus();
  await page.keyboard.press('Tab');
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(900);
    await page.keyboard.press('ArrowRight');
  }
  if (!(await label.isVisible())) throw new Error('the arrow keys show no label');
  await page.waitForTimeout(900);
};
