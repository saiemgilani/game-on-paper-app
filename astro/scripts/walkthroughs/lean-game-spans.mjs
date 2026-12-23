// 'lean-game-html' on a settled final: the Team Stats island starts with the Game box only, and the first quarter or
// half picked loads the rest from spans.json once. Desktop picks through the island's own select, a phone through the
// sticky bar ('game-phone-layout'). Either way the Overall box drops its percentiles on the half (the ladder is single
// full games), and back on the full game they return; no second request. The first pick is made to fail once: a line says
// so over the full game's numbers, and picking again loads it.
export default async (page, base) => {
  const fail = (msg) => { throw new Error(msg); };
  const loads = [];
  page.on('request', (r) => { if (r.url().includes('/spans.json')) loads.push(r.url()); });
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('astro-island:not([ssr]) #span-stats').waitFor({ state: 'attached', timeout: 30_000 });
  if (loads.length) fail(`spans.json loaded before any pick: ${loads.join(', ')}`);
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  const select = page.locator(phone ? '#gp-span' : '#team-stats #span-stats');
  const box = page.locator('#team-stats table', { has: page.locator('a[href*="robert_binion"]') }).first();
  const caption = box.locator('caption span');
  await box.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  if ((await caption.count()) !== 1) fail('the full game box is not ranked');
  const values = await select.locator('option').evaluateAll((os) => os.map((o) => o.value));
  const span = values.includes('h1') ? 'h1' : values.find((v) => v !== 'all');
  if (!span) fail('no quarter or half offered');
  await page.route('**/spans.json*', (r) => r.abort(), { times: 1 });
  await select.selectOption(span);
  const note = page.locator('#team-stats [data-span-failed]');
  await note.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await select.inputValue()) !== 'all') fail('a failed pick left its span selected');
  await note.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1800);
  const loaded = page.waitForResponse((r) => r.url().includes('/spans.json'), { timeout: 30_000 });
  await select.selectOption(span);
  const res = await loaded;
  if (res.status() !== 200) fail(`spans.json answered ${res.status()}`);
  await caption.waitFor({ state: 'detached', timeout: 10_000 });
  if (await note.count()) fail('the failed-load line stayed after the span loaded');
  await page.waitForTimeout(1800);
  await select.selectOption('all');
  await caption.waitFor({ state: 'attached', timeout: 5000 });
  const other = values.find((v) => v !== 'all' && v !== span);
  if (other) {
    await select.selectOption(other);
    await caption.waitFor({ state: 'detached', timeout: 5000 });
  }
  await page.waitForTimeout(1500);
  if (loads.length !== 2) fail(`expected the failed spans.json load and one more, saw ${loads.length}`);
};
