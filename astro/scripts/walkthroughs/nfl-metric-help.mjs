// NFL metric help (ACC-2026-0421): open a column's "?" on the team and player boards and read the NFL definition.
export default async (page, base) => {
  for (const [path, slug] of [['/nfl/year/2025/teams/offensive', 'adjusted-epa-play'], ['/nfl/year/2025/players/passing', 'epa-per-play-epa-play']]) {
    await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    const button = page.locator(`button[popovertarget="help-${slug}"]:visible`).first();
    await button.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    await button.click();
    const help = page.locator(`#help-${slug}`);
    if (!(await help.isVisible())) throw new Error(`${path}: the definition did not open`);
    if (/FBS|college/i.test(await help.innerText())) throw new Error(`${path}: college copy on an NFL board`);
    await page.waitForTimeout(2500);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  }
};
