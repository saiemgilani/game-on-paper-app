// 'static-wp-line' on a final game: the Win Probability heading and the GEI / odds / Download Chart line come with the
// page (one copy, outside the chart), the chart draws under them, and Download Chart still saves the chart as a PNG:
// the chart's script binds the link by id wherever it sits.
export default async (page, base) => {
  const fail = (msg) => { throw new Error(msg); };
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  const head = page.locator('#wp-section [data-flag="static-wp-line"]');
  if ((await head.count()) !== 1) fail('no server-rendered Win Probability head');
  if ((await page.locator('#wp-download').count()) !== 1) fail('expected one Download Chart link');
  const line = head.locator('p.text-small').last();
  if (!/Game Excitement Index:.*\|.*Odds:.*\|.*Download Chart/s.test(await line.innerText())) fail(`unexpected line: ${await line.innerText()}`);
  await head.scrollIntoViewIfNeeded();
  // the chart has drawn: its canvas has a size
  await page.waitForFunction(() => (document.getElementById('wpChart')?.getBoundingClientRect().height ?? 0) > 50, null, { timeout: 30_000 });
  await page.waitForTimeout(1200);
  const download = page.waitForEvent('download', { timeout: 15_000 });
  await page.locator('#wp-download').click();
  const file = await download;
  if (!/^game-wp-\d+\.png$/.test(file.suggestedFilename())) fail(`downloaded ${file.suggestedFilename()}`);
  await page.waitForTimeout(1200);
};
