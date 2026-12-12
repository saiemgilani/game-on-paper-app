// 'bball-share-builder' (ACC-2026-0171, A): the Graphic button on a basketball player page, a team page and a final
// game page opens the builder, draws the 1080x1350 graphic, switches theme and template, and downloads a PNG. The
// evidence build forces every 'preview' flag on, so the clean URLs render the button. The download is caught in the
// page (headless Chrome saves nothing). Each page's logos must load as images (CORS-open), not fall back to letters.
const PAGES = [['/nba/team/1610612751?season=2027', 1], ['/nba/players/1629029?season=2027', 1], ['/nba/game/401909088', 2]];

export default async (page, base) => {
  await page.addInitScript(() => {
    window.__saved = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download) return click.call(this);
      fetch(this.href).then((r) => r.blob()).then(async (b) => {
        const img = await createImageBitmap(b);
        window.__saved.push({ name: this.download, type: b.type, w: img.width, h: img.height });
      });
    };
    navigator.canShare = () => false; // the Share button falls back to the download
  });
  for (const [path, logos] of PAGES) {
    await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    const button = page.locator('button[data-flag="bball-share-builder"] >> visible=true');
    if ((await button.count()) !== 1) throw new Error(`${path}: expected one visible Graphic button, found ${await button.count()}`);
    await button.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => [...document.querySelectorAll('astro-island[component-url*="ShareGraphicBuilder"]')].every((i) => !i.hasAttribute('ssr')), null, { timeout: 30_000 });
    await button.click();
    const sheet = page.locator('dialog.share-graphic[open]');
    await sheet.waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('dialog.share-graphic[open] canvas')?.dataset.logos != null, null, { timeout: 15_000 });
    const drawnLogos = await page.evaluate(() => Number(document.querySelector('dialog.share-graphic[open] canvas').dataset.logos));
    if (drawnLogos !== logos) throw new Error(`${path}: ${drawnLogos} of ${logos} logos drew as images`);
    await page.waitForTimeout(800);
    // something was drawn: the middle of the canvas is not all background
    const inked = await page.evaluate(() => {
      const c = document.querySelector('dialog.share-graphic[open] canvas');
      const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4 * 97) if (px[i] < 200) n++;
      return n;
    });
    if (inked < 50) throw new Error(`${path}: the canvas looks empty (${inked} inked samples)`);
    await sheet.getByRole('button', { name: 'Dark' }).click();
    await page.waitForTimeout(1200);
    const select = sheet.locator('select');
    if (await select.count()) {
      await select.selectOption({ index: 1 });
      await page.waitForTimeout(1200);
    }
    await sheet.getByRole('button', { name: 'Share' }).click();
    // each page is a new document: its list starts empty
    await page.waitForFunction(() => window.__saved.length >= 1, null, { timeout: 10_000 });
    const saved = await page.evaluate(() => window.__saved.at(-1));
    if (saved.type !== 'image/png' || saved.w !== 1080 || saved.h !== 1350) throw new Error(`${path}: saved ${JSON.stringify(saved)}`);
    await page.waitForTimeout(800);
    await sheet.getByRole('button', { name: 'Close' }).click();
  }
};
