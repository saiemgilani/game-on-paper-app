// 'admin-purge': the /admin Overview tab's "Purge cached game pages" form. It starts on no tag, refuses a submit with
// neither a tag nor ids, and goes back to no tag after a tagged purge, so ids typed later never purge a tag left
// showing (every final game page, for game-completed). The purge request is answered here, never sent: this flow
// purges nothing. Admin-only, so it records only with an admin session, run locally against a production
// `astro build` + `npm run preview` whose .dev.vars sets ADMIN_PASS:
//   WALKTHROUGH_COOKIE="gop_admin=$(node scripts/mint-admin-cookie.mjs "$ADMIN_PASS")" \
//     BASE=http://localhost:4321 npm run walkthrough -- --steps scripts/walkthroughs/admin-purge.mjs
export default async (page, base) => {
  const sent = [];
  await page.route('**/admin/api/purge-game**', (route) => {
    const q = new URL(route.request().url()).searchParams;
    sent.push({ tags: q.get('tags'), ids: q.get('ids') });
    return route.fulfill({ json: { ok: true, results: { 'tag:game-completed': 'purged' } } });
  });
  await page.goto(base + '/admin', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  const tag = page.locator('#purge-tag');
  // no form (no admin session) is a failed recording, not a skip
  if ((await tag.count()) < 1) throw new Error('no purge form: set WALKTHROUGH_COOKIE to an admin session');
  const out = page.locator('#purge-result');
  const submit = page.locator('#ops-purge button[type="submit"]');
  const expect = (ok, what) => { if (!ok) throw new Error(what); };
  await page.waitForTimeout(1200);
  await page.locator('#ops-purge').scrollIntoViewIfNeeded();
  expect((await tag.inputValue()) === '', 'the form should start on no tag');
  expect((await page.locator('#ops-purge').getAttribute('autocomplete')) === 'off', 'the form should turn autocomplete off');
  await submit.click();
  await page.waitForTimeout(800);
  expect((await out.textContent()) === 'pick a tag or give ids', 'an empty submit should be refused');
  expect(sent.length === 0, 'an empty submit sent a purge');
  await tag.selectOption('game-completed');
  await page.waitForTimeout(800);
  await submit.click();
  await page.waitForFunction(() => document.getElementById('purge-result')?.textContent?.startsWith('purged'));
  await page.waitForTimeout(800);
  expect(sent.length === 1 && sent[0].tags === 'game-completed' && sent[0].ids === '', `unexpected request ${JSON.stringify(sent)}`);
  expect((await tag.inputValue()) === '', 'the tag should go back to no tag after a purge');
  // an id typed next is sent alone
  await page.locator('#purge-ids').fill('401752738');
  await page.waitForTimeout(800);
  await submit.click();
  await page.waitForFunction(() => document.getElementById('purge-result')?.textContent?.startsWith('purged'));
  expect(sent.length === 2 && sent[1].tags === '' && sent[1].ids === '401752738', `unexpected request ${JSON.stringify(sent)}`);
  await page.waitForTimeout(1200);
};
