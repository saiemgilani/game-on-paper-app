// Print and Download PNG on a team page ('print-export', ACC-2026-0297): the Print button calls window.print (stubbed here:
// headless Chromium has no dialog), the print stylesheet is shown with print media emulated, and the first chart's
// Download PNG link saves a file named for the page and chart.
export default async (page, base) => {
  await page.goto(base + '/year/2025/team/333', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.evaluate(() => { window.__printed = false; window.print = () => { window.__printed = true; }; });
  await page.locator('[data-print-page]').click();
  if (!(await page.evaluate(() => window.__printed))) throw new Error('Print did not call window.print');
  await page.emulateMedia({ media: 'print' });
  await page.waitForTimeout(2000);
  await page.emulateMedia({ media: 'screen' });
  const link = page.getByRole('link', { name: /^Download PNG/ }).first();
  await link.waitFor({ timeout: 30_000 });
  await link.scrollIntoViewIfNeeded();
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), link.click()]);
  if (!download.suggestedFilename().endsWith('.png')) throw new Error(`unexpected file ${download.suggestedFilename()}`);
  await page.waitForTimeout(1500);
};
