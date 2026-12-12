// G2 ('game-drive-summary'): open a final game's Team Stats, read the Drive Summary table, pick the 2nd quarter in the
// "Show only" select and watch the table switch to that window's drives; back to the full game, it returns. The
// flag is 'on' (owner 2026-12-12), so the table renders for every viewer. On a phone the table sits on the Drives tab and
// the sticky bar's select (#gp-span) drives the window, as game-phone-layout.mjs does.
export default async (page, base) => {
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  // the island hydrates on load; a change event before that would do nothing
  await page.locator('astro-island:not([ssr]) #span-stats').waitFor({ state: 'attached', timeout: 30_000 });
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  if (phone) await page.locator('.gp-tabs').getByRole('tab', { name: 'Drives' }).click();
  const select = page.locator(phone ? '#gp-span' : '#team-stats #span-stats');
  if ((await select.count()) !== 1) throw new Error(`expected one span selector, found ${await select.count()}`);
  const table = page.locator('#team-stats [data-flag="game-drive-summary"] table');
  if ((await table.count()) !== 1) throw new Error(`expected one Drive Summary table, found ${await table.count()}`);
  const drives = async () => (await table.locator('tr', { hasText: /^\s*Drives\s/ }).first().innerText()).replace(/\s+/g, ' ').trim();
  await table.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  const whole = await drives();
  const values = await select.locator('option').evaluateAll((os) => os.map((o) => o.value));
  const span = values.includes('q2') ? 'q2' : values.find((v) => v !== 'all');
  if (!span) throw new Error('the span selector offers no quarter or half');
  // a window's rows can arrive in a spans.json fetch ('lean-game-html'): poll, bounded, rather than a fixed delay
  const until = async (ok, msg) => {
    for (const end = Date.now() + 15_000; Date.now() < end; await page.waitForTimeout(250)) if (ok(await drives())) return;
    throw new Error(msg);
  };
  await select.selectOption(span);
  await until((t) => t !== whole, `the Drives row did not change for ${span}: ${whole}`);
  await page.waitForTimeout(2000);
  await select.selectOption('all');
  await until((t) => t === whole, 'back to the full game, the Drives row did not return');
  await page.waitForTimeout(2000);
};
