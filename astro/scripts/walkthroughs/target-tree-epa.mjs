// Open Alabama's 2025 season page at the Target Share tree with receivers coloured by EPA per target
// ('target-tree-epa'): check the key and that some arcs are green and some purple, hover the deepest green arc
// so its <title> (targets, share, EPA per target) shows, then open 2024, whose play-by-play names few receivers on
// incompletions, and check the tree says it is not coloured. The evidence build forces every 'preview' flag on
// (lighthouse-compare.mjs), so the clean URL renders it.
export default async (page, base) => {
  await page.goto(base + '/year/2025/team/333', { waitUntil: 'networkidle', timeout: 90_000 });
  const panel = page.locator('#season-target-tree-panel');
  if ((await panel.count()) !== 1) throw new Error(`expected one Target Share panel, found ${await panel.count()}`);
  await panel.locator('svg').scrollIntoViewIfNeeded();
  const key = panel.locator('[data-epa-key]');
  if (!/^Receiver colour/.test((await key.textContent()).trim())) throw new Error(`no colour key: "${await key.textContent()}"`);
  const green = panel.locator('path.hulk-text-green'), purple = panel.locator('path.hulk-text-purple');
  if ((await green.count()) === 0 || (await purple.count()) === 0) {
    throw new Error(`expected green and purple arcs, found ${await green.count()} / ${await purple.count()}`);
  }
  await page.waitForTimeout(1500);
  // the deepest green: the highest fill-opacity among the green arcs
  const ops = await green.evaluateAll((ps) => ps.map((p) => Number(p.getAttribute('fill-opacity'))));
  await green.nth(ops.indexOf(Math.max(...ops))).hover();
  await page.waitForTimeout(2000);

  // 2024's play-by-play leaves the receiver off most incompletions: the same panel says why it is not coloured
  await page.goto(base + '/year/2024/team/333#season-target-tree-panel', { waitUntil: 'networkidle', timeout: 90_000 });
  const panel24 = page.locator('#season-target-tree-panel');
  await panel24.locator('svg').scrollIntoViewIfNeeded();
  const note = (await panel24.locator('[data-epa-key]').textContent()).trim();
  if (!note.startsWith('Receivers are not coloured by EPA per target in 2024')) throw new Error(`2024: expected the not-coloured note, got "${note}"`);
  if ((await panel24.locator('path.hulk-text-green, path.hulk-text-purple').count()) !== 0) throw new Error('2024: arcs still coloured');
  await page.waitForTimeout(1500);
};
