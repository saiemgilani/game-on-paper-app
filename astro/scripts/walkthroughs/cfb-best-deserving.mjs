// The playoff page's Best and Most Deserving board ('cfb-best-deserving'): scroll to it, then drag the weight on Most
// Deserving to 0% (Best only), 100% (Most Deserving only) and back to 50%, watching the cut line and the two lists move.
// The flag is 'preview'; the evidence builds force preview flags on. Without a projection the page has no board and this
// flow says so.
export default async (page, base) => {
  const res = await page.goto(base + '/playoff', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto /playoff failed: status ${res ? res.status() : '(no response)'}`);
  const board = page.locator('#best-deserving');
  if (!(await board.count())) { console.log('no Best and Most Deserving board: no projection, or the flag is off'); return; }
  await board.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  const slider = page.locator('#best-deserving-weight');
  for (const v of ['0', '100', '50']) {
    await slider.fill(v);
    await page.waitForTimeout(2000);
  }
};
