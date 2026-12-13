// Shoots each mock's three scenes at 375 and 1280 wide, light and dark (prefers-color-scheme emulated).
// Run: node docs/mockups/gold-plus-badge/shoot.mjs <outDir>   (needs a global playwright-core and Chrome;
// VISUAL_CHECK_EXECUTABLE overrides the Chrome path, as astro/scripts/visual-check.mjs does)
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(join(execSync('npm root -g').toString().trim(), 'playwright-core'));
const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? join(here, 'shots');
mkdirSync(out, { recursive: true });
const exe = process.env.VISUAL_CHECK_EXECUTABLE ?? 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe';

const browser = await chromium.launch({ executablePath: exe });
const report = [];
for (const key of ['today', 'pill', 'outline', 'mark', 'shield-flat', 'shield-metal', 'shield-plus'])
  for (const [dev, width, height] of [['mobile', 375, 812], ['desktop', 1280, 800]])
    for (const scheme of ['light', 'dark']) {
      const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme });
      const page = await ctx.newPage();
      await page.goto(pathToFileURL(join(here, `mock-${key}.html`)).href);
      await page.evaluate(() => document.fonts.ready);
      for (const scene of ['header', 'card', 'hero']) {
        const el = page.locator(`#scene-${scene}`);
        await el.screenshot({ path: join(out, `${key}-${scene}-${dev}-${scheme}.png`) });
      }
      // the colors the badges actually sit on, for the contrast table
      report.push({ key, dev, scheme, ...(await page.evaluate(() => {
        const bg = (s) => { let e = document.querySelector(s); while (e) { const c = getComputedStyle(e).backgroundColor; if (c !== 'rgba(0, 0, 0, 0)') return c; e = e.parentElement; } return 'none'; };
        return { menuBg: bg('.dropdown-menu'), bodyBg: bg('body'), text: getComputedStyle(document.querySelector('.dropdown-item')).color, font: getComputedStyle(document.body).fontFamily.split(',')[0] };
      })) });
      await ctx.close();
    }
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 600 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await ctx.newPage();
  await page.goto(pathToFileURL(join(here, 'specimen.html')).href);
  await page.evaluate(() => document.fonts.ready);
  for (const key of ['pill', 'outline', 'mark', 'shield-flat', 'shield-metal', 'shield-plus']) await page.locator(`#spec-${key}`).screenshot({ path: join(out, `${key}-specimen.png`) });
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify(report.filter((r) => r.key === 'pill'), null, 1));
