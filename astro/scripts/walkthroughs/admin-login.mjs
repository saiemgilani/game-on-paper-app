// Admin sign-in (ACC-2026-0134): the login page's copy, then a failed sign-in landing back on the
// form with its error. The evidence build has neither ADMIN_ACCOUNTS nor a known password, so this
// records the shared-login copy and the failure path; a named-account sign-in is covered by
// test/adminAccounts.test.ts.
export default async (page, base) => {
  const res = await page.goto(base + '/admin/login', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto /admin/login failed: status ${res ? res.status() : '(no response)'}`);
  await page.waitForTimeout(1200);
  await page.locator('#username').fill('walkthrough');
  await page.locator('#password').fill('not the password');
  await Promise.all([page.waitForURL(/err=1/), page.getByRole('button', { name: 'Sign in' }).click()]);
  await page.locator('.alert-danger').waitFor();
  await page.waitForTimeout(1500);
};
