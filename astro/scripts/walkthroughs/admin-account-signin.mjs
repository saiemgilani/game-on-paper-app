// Named-account sign-in and sign-out (ACC-2026-0134). LOCAL ONLY: it needs a build whose
// ADMIN_ACCOUNTS and ADMIN_SESSION_SECRET hold a throwaway account, which the CI evidence build
// does not have, so the PR names scripts/walkthroughs/admin-login.mjs there instead. Run it with
// that account's credentials in WALKTHROUGH_ADMIN_USER / WALKTHROUGH_ADMIN_PASSWORD:
//   BASE=http://localhost:4321 WALKTHROUGH_ADMIN_USER=<u> WALKTHROUGH_ADMIN_PASSWORD=<pw> \
//     npm run walkthrough -- --steps scripts/walkthroughs/admin-account-signin.mjs
// Flow: sign in, /admin names the account, Sign out, then /admin sends the browser back to the form.
export default async (page, base) => {
  const user = process.env.WALKTHROUGH_ADMIN_USER;
  const password = process.env.WALKTHROUGH_ADMIN_PASSWORD;
  if (!user || !password) throw new Error('set WALKTHROUGH_ADMIN_USER and WALKTHROUGH_ADMIN_PASSWORD (a throwaway named account)');
  const res = await page.goto(base + '/admin/login', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto /admin/login failed: status ${res ? res.status() : '(no response)'}`);
  await page.waitForTimeout(1000);
  await page.locator('#username').fill(user);
  await page.locator('#password').fill(password);
  await Promise.all([page.waitForURL((u) => u.pathname === '/admin'), page.getByRole('button', { name: 'Sign in' }).click()]);
  await page.locator('#admin-who').waitFor();
  await page.waitForTimeout(2500);
  await Promise.all([page.waitForURL((u) => u.pathname === '/admin/login'), page.getByRole('button', { name: 'Sign out' }).click()]);
  await page.waitForTimeout(1200);
  // the session is gone: /admin goes back to the form
  await page.goto(base + '/admin', { waitUntil: 'networkidle', timeout: 90_000 });
  if (new URL(page.url()).pathname !== '/admin/login') throw new Error(`still signed in after sign-out: ${page.url()}`);
  await page.waitForTimeout(1200);
};
