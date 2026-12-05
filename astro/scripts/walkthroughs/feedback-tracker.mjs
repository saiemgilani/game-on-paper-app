// 'feedback-tracker': the admin Feedback tab. Pick who you are, move a report to Triaged with a note and a
// PR, see it saved, then follow a register permalink (#ACC-…) to its entry. Admin-only, and it needs the
// GOP_ADMIN KV binding with entries in it, so it records only locally: a production `astro build` +
// `npm run preview` whose wrangler.jsonc binds GOP_ADMIN and whose .dev.vars sets ADMIN_PASS, seeded with
// synthetic reports (POST /admin/api/feedback-tracker {op:'upsert'}; never real feedback):
//   WALKTHROUGH_COOKIE="gop_admin=$(node scripts/mint-admin-cookie.mjs "$ADMIN_PASS")" \
//     BASE=http://localhost:4321 npm run walkthrough -- --steps scripts/walkthroughs/feedback-tracker.mjs
export default async (page, base) => {
  await page.goto(base + '/admin?tab=feedback', { waitUntil: 'load', timeout: 90_000 });
  const first = page.locator('#fb-list .fb-entry').first();
  // the flow exists to exercise the tab: no entries (no admin session, no binding, no seed) is a failed recording
  await first.waitFor({ timeout: 15_000 }).catch(() => {
    throw new Error('no feedback entries: set WALKTHROUGH_COOKIE to an admin session, bind GOP_ADMIN and seed it');
  });
  await page.waitForTimeout(1200);
  // a save without a name is refused, and says so
  const form = page.locator('#fb-list form.fb-edit').last();
  const id = await form.getAttribute('data-id');
  await form.locator('button[type=submit]').click();
  await form.locator('.fb-msg', { hasText: 'Pick who you are' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1000);
  await page.selectOption('#fb-who', { index: 1 });
  await form.locator('select[name=status]').selectOption('triaged');
  await form.locator('input[name=prs]').fill('GOP#9004');
  await form.locator('input[name=note]').fill('looked at it: repro on the game page');
  await page.waitForTimeout(800);
  await form.locator('button[type=submit]').click();
  const saved = page.locator(`[id="${id}"] .fb-msg`, { hasText: 'Saved' });
  await saved.waitFor({ timeout: 10_000 });
  await page.locator(`[id="${id}"] details summary`).click();
  await page.waitForTimeout(2000);
  // a register permalink: the tab clears the filters if they hide the entry, scrolls to it and outlines it
  // (skipped when no seeded entry carries a register id: getAttribute would wait for one that never comes)
  const linked = page.locator('#fb-list .fb-entry[data-acc^="ACC-"]');
  const acc = (await linked.count()) > 0 ? await linked.first().getAttribute('data-acc') : null;
  if (acc) {
    await page.goto(`${base}/admin?tab=feedback#${acc}`, { waitUntil: 'load', timeout: 90_000 });
    await page.locator('.fb-entry.fb-target').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(2500);
  }
};
