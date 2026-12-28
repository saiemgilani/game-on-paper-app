// 'admin-changelog': the Header's Admin link (admin session only) to /admin, its Changelog tab, then the
// "Only PRs that answer feedback" filter on and off. Admin-only, so this records only with an admin session:
// the pr-evidence build has a random ADMIN_PASS, and the flow is run locally against a production
// `astro build` + `npm run preview` whose .dev.vars sets ADMIN_PASS, after `npm run admin-changelog`:
//   WALKTHROUGH_COOKIE="gop_admin=$(node scripts/mint-admin-cookie.mjs "$ADMIN_PASS")" \
//     BASE=http://localhost:4321 npm run walkthrough -- --steps scripts/walkthroughs/admin-changelog.mjs
export default async (page, base) => {
  await page.goto(base + '/', { waitUntil: 'load', timeout: 90_000 });
  const admin = page.locator('#nav-admin');
  // no link (no admin session) is a failed recording, not a skip
  if ((await admin.count()) < 1) throw new Error('no Admin link: set WALKTHROUGH_COOKIE to an admin session');
  // the phone layout keeps the nav collapsed
  const directory = page.locator('#task-strip [data-open="Directory"]');
  if (await directory.isVisible()) await directory.click();
  else if (!(await admin.isVisible())) await page.locator('button[aria-controls="navOptions"]').click();
  await page.waitForTimeout(800);
  await admin.click();
  // the admin dashboards keep loading data: wait for the document, not every request
  await page.waitForURL(/\/admin$/, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForTimeout(1200);
  await page.locator('a.nav-link[href="/admin/changelog"]').click();
  await page.waitForURL(/\/admin\/changelog$/, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const box = page.locator('#cl-fb-only');
  if ((await box.count()) < 1) throw new Error('no changelog data: run `npm run admin-changelog` before the build');
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(1200);
  await page.mouse.wheel(0, -900);
  await box.check();
  await page.waitForTimeout(2000);
  await box.uncheck();
  await page.waitForTimeout(1500);
};
