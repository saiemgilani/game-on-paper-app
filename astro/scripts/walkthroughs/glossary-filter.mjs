// The glossary with both sports on it (the evidence build forces every 'preview' flag on, the basketball leagues
// with them): the NBA Header's Tools > Glossary opens it filtered to basketball, All shows every term, and the search
// narrows it to a term.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/scoreboard', { waitUntil: 'domcontentloaded', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto /nba/scoreboard failed: status ${res ? res.status() : '(no response)'}`);
  const toggle = page.locator('button[data-bs-target="#navOptions"]');
  if (await toggle.isVisible()) {
    await toggle.click();
    await page.locator('#navOptions.show').waitFor({ state: 'visible', timeout: 5000 });
  }
  const directory = page.locator('#task-strip [data-open="Directory"]');
  if (await directory.isVisible()) await directory.click();
  else await page.locator('#navOptions a.dropdown-toggle', { hasText: 'Tools' }).click();
  const link = page.locator('#navOptions .dropdown-menu a, #task-directory a', { hasText: 'Glossary' });
  const href = await link.getAttribute('href');
  // The evidence build also enables bball-site-pages. Keep the league header.
  const destination = '/nba/glossary/#sport=basketball';
  if (href !== destination) throw new Error(`the NBA Header's glossary link is ${href}`);
  await page.waitForTimeout(800);
  await Promise.all([page.waitForURL(new URL(destination, base).href, { timeout: 30_000 }), link.click()]);
  await page.locator('#glossary-filter').waitFor({ state: 'visible', timeout: 10_000 });
  const visible = () => page.locator('.glossary-entry:not([hidden])');
  const sports = await visible().evaluateAll((es) => es.map((e) => e.dataset.sports));
  if (!sports.length || sports.some((s) => !s.split(' ').includes('basketball'))) throw new Error(`basketball filter shows ${sports.join(', ')}`);
  // what a reader sees, through the real cascade: Bootstrap's !important utilities once beat [hidden] here
  if (await page.locator('#expected-points-added-epa').isVisible()) throw new Error('a football term is visible under the basketball filter');
  if (await page.locator('.glossary-section[data-letter="H"]').isVisible()) throw new Error('the football-only H section is visible under the basketball filter');
  if (await page.locator('.glossary-letter[data-glossary-letter="H"]').isVisible()) throw new Error('the football-only H nav entry is visible under the basketball filter');
  // an in-page anchor keeps the filter
  await page.evaluate(() => { location.hash = '#glossary-section-P'; });
  await page.waitForTimeout(500);
  if (await page.locator('#expected-points-added-epa').isVisible()) throw new Error('a letter link cleared the basketball filter');
  await page.waitForTimeout(2000);
  await page.locator('[data-glossary-sport=""]').click();
  const all = await page.locator('.glossary-entry').count();
  if ((await visible().count()) !== all) throw new Error('All does not show every term');
  await page.waitForTimeout(1500);
  await page.locator('#glossary-search').fill('true shooting');
  await page.waitForTimeout(500);
  // the term itself, and any other whose definition mentions it; never an unrelated one
  if (!(await page.locator('#true-shooting-percentage-ts').isVisible())) throw new Error("search 'true shooting' hides TS%");
  if (await page.locator('#expected-points-added-epa').isVisible()) throw new Error("search 'true shooting' still shows EPA");
  const n = await visible().count();
  if (n < 1 || n > 4) throw new Error(`search 'true shooting' shows ${n} terms`);
  await page.waitForTimeout(2000);
};
