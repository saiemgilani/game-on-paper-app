// 'plus-gold-logo' (utils/plusLogo.ts): the gold GP+ shield as the Header logo for a browser signed into Plus. The
// evidence build forces every 'preview' flag on and has no Plus subscriber, so this stands in for the sign-in by
// leaving the Plus hint (localStorage gop:plus, what /plus and every Plus render leave): the glossary and the home page
// then draw the gold shield before their first paint. (A game page has its own header, GameHeader, with no site logo.) Dropping the hint, as a sign-out form does, brings the blue
// shield back. The signed-in renders that draw it server-side are covered by test/plusGoldLogo.render.test.ts.
// Order matters: the home scoreboard's My teams sync asks /plus/api/teams once it sees the hint, and with no session
// here the 401 drops the hint (utils/myTeams.ts), so the home page is the last page read with the hint set.
const BLUE = '/assets/img/favicon.svg';
const GOLD = '/assets/img/favicon-plus.svg';
const PAGE = '/glossary';
const logo = (page) => page.locator('img[data-flag="plus-gold-logo"]');

async function expectLogo(page, src) {
  await logo(page).waitFor({ state: 'visible', timeout: 10_000 });
  const got = await logo(page).getAttribute('src');
  if (got !== src) throw new Error(`the Header logo is ${got}, expected ${src}`);
  await page.waitForTimeout(1500);
}

export default async (page, base) => {
  await page.goto(base + PAGE, { waitUntil: 'networkidle', timeout: 60_000 });
  await expectLogo(page, BLUE);
  await page.evaluate(() => localStorage.setItem('gop:plus', '1'));
  await page.reload({ waitUntil: 'networkidle', timeout: 60_000 });
  await expectLogo(page, GOLD);
  await page.goto(base + '/', { waitUntil: 'networkidle', timeout: 60_000 });
  await expectLogo(page, GOLD);
  await page.evaluate(() => localStorage.removeItem('gop:plus'));
  await page.goto(base + PAGE, { waitUntil: 'networkidle', timeout: 60_000 });
  await expectLogo(page, BLUE);
};
