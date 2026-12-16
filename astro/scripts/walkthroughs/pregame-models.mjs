// S18 ('pregame-models'): the Matchup Builder's Model Ratings for two 2025 teams, then for two seasons (2019 LSU against 2026
// Ohio State, each with its own FPI day), then a scheduled 2026 bowl's pregame page. The evidence build forces every
// 'preview' flag on except 'gop-plus', so both tables render.
export default async (page, base) => {
  const open = async (path) => {
    await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    const section = page.locator('[data-flag="pregame-models"]');
    if ((await section.count()) !== 1) throw new Error(`expected one Model Ratings section on ${path}, found ${await section.count()}`);
    if (!(await section.getByText('FPI as of').count())) throw new Error(`expected the FPI rows on ${path}`);
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2500);
    return section;
  };
  // 2025 has projected wins: the table, or the Plus card for a reader without Plus once 'gop-plus' is on
  const both = await open('/game/matchup?awaySeason=2025&awayTeamId=61&homeSeason=2025&homeTeamId=333');
  if ((await both.locator('#projected-wins, #plus-teaser').count()) !== 1) throw new Error('expected the projected wins or the Plus card in their place');
  const two = await open('/game/matchup?awaySeason=2019&awayTeamId=99&homeSeason=2026&homeTeamId=194');
  if ((await two.locator('#fpi-ratings thead th.numeral').allTextContents()).join() !== '2019,2026') throw new Error('expected a season over each team');
  // pregame only until it kicks off (2026-12-31); after that, name a game still to play
  await open('/game/401874396');
};
