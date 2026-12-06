// 'static-wp-line' on a final game: the Win Probability heading and the GEI / odds / Download Chart line come with the
// page (one copy, outside the chart), the chart draws under them, and Download Chart saves the chart as a PNG once the
// chart has bound it (the page's link ships inert until then).
import { readFileSync } from 'node:fs';

export default async (page, base) => {
  const fail = (msg) => { throw new Error(msg); };
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  const head = page.locator('#wp-section [data-flag="static-wp-line"]');
  if ((await head.count()) !== 1) fail('no server-rendered Win Probability head');
  if ((await page.locator('#wp-download').count()) !== 1) fail('expected one Download Chart link');
  const line = head.locator('p.text-small').last();
  if (!/Game Excitement Index:.*\|.*Odds:.*\|.*Download Chart/s.test(await line.innerText())) fail(`unexpected line: ${await line.innerText()}`);
  await head.scrollIntoViewIfNeeded();
  // the chart has drawn and bound the link (wp-export.mjs waits the same way); binding lifts the inert state
  await page.waitForFunction(() => { const a = document.getElementById('wp-download'); return !!a?.onclick && !a.hasAttribute('aria-disabled'); }, null, { timeout: 30_000 });
  if (await page.locator('#wp-download').getAttribute('aria-disabled')) fail('the bound link is still aria-disabled');
  await page.waitForTimeout(1200);
  const download = page.waitForEvent('download', { timeout: 15_000 });
  await page.locator('#wp-download').click();
  const file = await download;
  if (!/^game-wp-\d+\.png$/.test(file.suggestedFilename())) fail(`downloaded ${file.suggestedFilename()}`);
  // a PNG, not the page saved under a .png name
  const bytes = readFileSync(await file.path());
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') fail(`the download is not a PNG (${bytes.length} bytes)`);
  await page.waitForTimeout(1200);
};
