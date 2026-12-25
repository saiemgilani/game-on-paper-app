// 'data-error-report' (ACC-2026-0614): the footer link fills in the page, and an empty form does not send. The report is
// typed but never sent: a real build would post it to the team's inbox.
export default async (page, base) => {
  await page.goto(base + '/glossary', { waitUntil: 'networkidle', timeout: 90_000 });
  const link = page.locator('[data-flag="data-error-report"] a');
  await link.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/\/report-error/, { timeout: 60_000 }), link.click()]);
  await page.waitForLoadState('networkidle');
  const from = await page.inputValue('#report-page');
  if (!from.startsWith('/glossary')) throw new Error(`the page field says "${from}"`);
  const empty = await page.locator('#report-form').evaluate((f) => f.checkValidity());
  if (empty) throw new Error('an empty report can be sent');
  await page.locator('#report-wrong').pressSequentially('The third team shows 10-1 and should be 9-2.', { delay: 30 });
  await page.fill('#report-right', '9-2');
  await page.waitForTimeout(2000);
};
