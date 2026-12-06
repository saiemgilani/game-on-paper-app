// Account deletion (lane G7): the link mailed to the address deletes only from the browser signed in as it, and
// only by its button's POST. The evidence build forces every 'preview' flag on and has no signed-in subscriber, so a
// made-up token shows the signed-out state (sign in first, no button), its Sign in link, and the page a finished
// deletion lands on. Signed-in steps (the button, the cancel) are covered by test/accountData.test.ts.
const LINK = '/account/delete?t=' + 'ab'.repeat(32);

export default async (page, base) => {
  await page.goto(base + LINK, { waitUntil: 'networkidle', timeout: 60_000 });
  await page.locator('#account-delete-signin').waitFor({ state: 'visible', timeout: 10_000 });
  if (await page.locator('#account-delete-confirm').count()) throw new Error('signed out, the link page must not show the delete button');
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL((u) => u.pathname === '/pro/login', { timeout: 15_000 }), page.locator('#account-delete-signin a').click()]);
  await page.waitForTimeout(1500);
  await page.goto(base + '/account/delete?deleted=1', { waitUntil: 'networkidle', timeout: 60_000 });
  await page.locator('#account-deleted').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(1500);
};
