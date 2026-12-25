import { afterEach, describe, expect, test, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEAGUES, NBA_LOGO_ABBR, NFL_LOGO_ABBR, headshotSrc, playerPhotoSrc, smallTeamLogo, leagueFromLocation, leaguePath, meetingLabel, nflPostseasonWeeks, nflRegularSeasonWeeks, splitLeague, teamLogoSrc, teamLogoUrl, weekLabel } from '../src/utils/league';

describe('splitLeague', () => {
    test('strips the nfl prefix and keeps everything else', () => {
        expect(splitLeague('/nfl/game/401772944')).toEqual({ league: 'nfl', rest: '/game/401772944' });
        expect(splitLeague('/nfl')).toEqual({ league: 'nfl', rest: '/' });
        expect(splitLeague('/nfl/')).toEqual({ league: 'nfl', rest: '/' });
        expect(splitLeague('/game/1')).toEqual({ league: 'cfb', rest: '/game/1' });
        expect(splitLeague('/nflx/anything')).toEqual({ league: 'cfb', rest: '/nflx/anything' });
        expect(splitLeague('/')).toEqual({ league: 'cfb', rest: '/' });
    });
});

describe('leaguePath', () => {
    test('is the identity for cfb and undefined', () => {
        expect(leaguePath('cfb', '/game/1')).toBe('/game/1');
        expect(leaguePath(undefined, '/teams/')).toBe('/teams/');
    });
    test('prefixes nfl and collapses the root', () => {
        expect(leaguePath('nfl', '/game/1')).toBe('/nfl/game/1');
        expect(leaguePath('nfl', '/')).toBe('/nfl');
        expect(leaguePath('nfl', '/nfl/game/1')).toBe('/nfl/game/1'); // never double-prefixes
    });
});

describe('LEAGUES', () => {
    test('cfb keeps every value the site uses today', () => {
        expect(LEAGUES.cfb).toMatchObject({
            urlPrefix: '', espnPath: 'college-football', defaultGroup: 80, scoreboardCacheKey: 'scoreboard',
            sdvEnabled: true, sdvApiBase: 'https://data.sportsdataverse.org/v1/cfb',
        });
        expect(LEAGUES.cfb.scoreboardQuery).toBe('group=80&limit=1000&');
    });
    test('nfl differs only where ESPN and the data differ', () => {
        expect(LEAGUES.nfl).toMatchObject({
            urlPrefix: '/nfl', espnPath: 'nfl', espnCoreLeague: 'nfl', defaultGroup: null, scoreboardQuery: '',
            scoreboardCacheKey: 'scoreboard:nfl', sdvEnabled: true, regularSeasonWeeks: 18, postseasonWeeks: 5,
        });
        expect(LEAGUES.nfl.seasons[0]).toBe(2002);
    });
});

describe('teamLogoUrl', () => {
  test('NFL dark logos use the abbreviation path (numeric 500-dark is a 404)', () => {
    expect(teamLogoUrl('nfl', 8, true)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500-dark/det.png');
    expect(teamLogoUrl('nfl', '18', true)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500-dark/no.png');
  });
  // ESPN stopped refreshing the numeric-id files (`nfl/500/10.png` is the Titans' pre-2026 logo, stamped 2018); the
  // abbreviation files carry the current marks (`nfl/500/ten.png`, 2026), so light logos use the abbreviation too.
  test('NFL light logos use the abbreviation path (the numeric files are stale)', () => {
    expect(teamLogoUrl('nfl', '10', false)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500/ten.png');
    expect(teamLogoUrl('nfl', 8, false)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500/det.png');
    expect(teamLogoUrl('nfl', '10', true)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500-dark/ten.png');
  });
  test('an NFL id outside the map falls back to the numeric light logo, never a dead dark URL', () => {
    expect(teamLogoUrl('nfl', 999, true)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500/999.png');
    expect(teamLogoUrl('nfl', 999, false)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500/999.png');
  });
  test('Central Baptist has no MBB logo in either theme; other leagues keep their own mappings', () => {
    const fallback = 'https://a.espncdn.com/i/teamlogos/default-team-logo-500.png';
    expect(teamLogoUrl('mbb', '3079', false)).toBe(fallback);
    expect(teamLogoUrl('mbb', 3079, true)).toBe(fallback);
    expect(teamLogoUrl('mbb', 3158, false)).toBe(fallback);
    expect(teamLogoUrl('mbb', 14632, false)).toBe(fallback);
    expect(teamLogoUrl('mbb', '14632', true)).toBe(fallback);
    expect(smallTeamLogo('mbb', 14632)).toBe('https://a.espncdn.com/combiner/i?img=/i/teamlogos/default-team-logo-500.png&w=100&h=100');
    expect(teamLogoUrl('mbb', '3158', true)).toBe(fallback);
    expect(teamLogoUrl('cfb', 3079, false)).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500/3079.png');
    expect(teamLogoUrl('mbb', 150, true)).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500-dark/150.png');
  });
  test('CFB keeps numeric ids in both modes', () => {
    // Captured from ESPN /mens-college-basketball/teams/130183 on 2026-12-22.
    const cleary = 'https://a.espncdn.com/guid/ad886e65-a9d3-39df-8582-59e796abdf30/logos/default';
    expect(teamLogoUrl('mbb', 128438, false)).toBe(cleary + '.png');
    expect(teamLogoUrl('mbb', '128438', true)).toBe(cleary + '-dark.png');
    expect(teamLogoUrl('wbb', 128438, false)).toContain('/ncaa/500/128438.png');
    const lions = 'https://a.espncdn.com/guid/593f7eb2-a40e-34c5-9f07-a4e8d4da61b7/logos/default';
    expect(teamLogoUrl('mbb', '130183', false)).toBe(lions + '.png');
    expect(teamLogoUrl('mbb', 130183, true)).toBe(lions + '-dark.png');
    expect(teamLogoUrl('cfb', 251, true)).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500-dark/251.png');
    expect(teamLogoUrl(undefined, 251, false)).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500/251.png');
  });
  // ESPN's team ids: the NFL's are 1-30, 33 and 34 (31 and 32 were never used); the NBA's are 1-30
  const ids = (n: number, ...extra: number[]) => [...Array.from({ length: n }, (_, i) => i + 1), ...extra].map(String).sort();
  test('the map covers exactly the 32 NFL ESPN ids with distinct abbreviations', () => {
    expect(Object.keys(NFL_LOGO_ABBR).sort()).toEqual(ids(30, 33, 34));
    expect(new Set(Object.values(NFL_LOGO_ABBR)).size).toBe(32);
    // the ids whose abbreviation a reader can't guess from the city (relocations and the Titans' rebrand)
    expect(NFL_LOGO_ABBR).toMatchObject({ '10': 'ten', '13': 'lv', '14': 'lar', '24': 'lac', '28': 'wsh', '30': 'jax', '33': 'bal', '34': 'hou' });
  });
  test('the NBA map covers exactly the 30 NBA ESPN ids with distinct abbreviations', () => {
    expect(Object.keys(NBA_LOGO_ABBR).sort()).toEqual(ids(30));
    expect(new Set(Object.values(NBA_LOGO_ABBR)).size).toBe(30);
    expect(NBA_LOGO_ABBR).toMatchObject({ '3': 'no', '12': 'lac', '17': 'bkn', '25': 'okc', '26': 'utah', '29': 'mem', '30': 'cha' });
  });
});

// A component that builds `teamlogos/<league>/500/<id>.png` itself skips teamLogoUrl's abbreviation path, so an NFL or NBA
// page draws the stale numeric file (the Titans' pre-2026 logo on /nfl/team/10). Every light logo goes through teamLogoUrl.
describe('no component builds an ESPN team-logo URL from a league variable', () => {
  const SRC = fileURLToPath(new URL('../src/', import.meta.url));
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  const files = walk(SRC).filter((p) => /\.(astro|svelte|ts|js)$/.test(p) && relative(SRC, p).replace(/\\/g, '/') !== 'utils/league.ts');
  test('there are files to check', () => expect(files.length).toBeGreaterThan(200));
  const hitsOf = (re: RegExp, allow: string[] = []) => files
    .filter((p) => !allow.includes(relative(SRC, p).replace(/\\/g, '/')))
    .flatMap((p) => readFileSync(p, 'utf8').split(/\r?\n/)
      .flatMap((line, i) => (re.test(line) ? [`${relative(SRC, p)}:${i + 1}`] : [])));
  test('no teamlogos/<nfl|nba|wnba|${...}>/500/<id> outside teamLogoUrl', () => {
    // a light (500) file named by an interpolated or concatenated id, under a pro league or a league picked at runtime
    // (espnLogoLeague(...), cfg.logoLeague, ...); a hard-coded college path (ncaa/500/${id}) is current and allowed
    expect(hitsOf(/teamlogos\/(?:nfl|nba|wnba|\$\{[^}]*\})\/500\/(?:\$\{|['"]\s*\+)/)).toEqual([]);
  });
  test('only teamLogoUrl turns a league into a logo path', () => {
    // catches the paths a URL pattern can't see (concatenation, a path built in its own variable). nba/scoreboard.ts is
    // the one exception: its dark-logo CSS is keyed by abbreviation already, and its espnLogoLeague call is a college test
    expect(hitsOf(/\bespnLogoLeague\(|\.logoLeague\b/, ['nba/scoreboard.ts'])).toEqual([]);
  });
});

describe('nflRegularSeasonWeeks', () => {
    test('17 through 2020, 18 from 2021, 18 when the season is unknown', () => {
        expect(nflRegularSeasonWeeks(1999)).toBe(17);
        expect(nflRegularSeasonWeeks(2020)).toBe(17);
        expect(nflRegularSeasonWeeks(2021)).toBe(18);
        expect(nflRegularSeasonWeeks(2025)).toBe(18);
        expect(nflRegularSeasonWeeks('2020')).toBe(17);
        expect(nflRegularSeasonWeeks(undefined)).toBe(18);
    });
});

// ACC-2026-0148: the week nav named 2026's postseason week 4 "Pro Bowl" while ESPN files Super Bowl LXI there. Each era
// below is ESPN's calendar as read on 2026-12-04 (site.api.espn.com .../nfl/scoreboard?dates=<season>&seasontype=3).
describe('nflPostseasonWeeks', () => {
    const head = ['Wild Card', 'Divisional', 'Conference Championship'];
    test('through 2008 the Pro Bowl is week 5, after the Super Bowl', () => {
        for (const s of [2002, 2008, '2008']) expect(nflPostseasonWeeks(s)).toEqual([...head, 'Super Bowl', 'Pro Bowl']);
    });
    test('2009-2025 the Pro Bowl is week 4 and the Super Bowl week 5', () => {
        for (const s of [2009, 2024, 2025]) expect(nflPostseasonWeeks(s)).toEqual([...head, 'Pro Bowl', 'Super Bowl']);
    });
    test('2026 has no Pro Bowl week: week 4 is the Super Bowl and there is no week 5', () => {
        expect(nflPostseasonWeeks(2026)).toEqual([...head, 'Super Bowl']);
        expect(nflPostseasonWeeks('2026')).toHaveLength(4);
        // an unknown season is the current era, never the pre-2009 one
        for (const s of [undefined, null, '', 0]) expect(nflPostseasonWeeks(s)).toEqual([...head, 'Super Bowl']);
    });
    test("the sitemap lists each season's own postseason weeks", async () => {
        const { GET: sitemap } = await import('../src/pages/sitemap.xml');
        const xml = await ((sitemap as any)({} as any) as Response).text();
        expect(xml).toContain('/nfl/year/2025/type/3/week/5</loc>');
        expect(xml).toContain('/nfl/year/2026/type/3/week/4</loc>');
        expect(xml).not.toContain('/nfl/year/2026/type/3/week/5</loc>');
    });
});

describe('weekLabel', () => {
    test('names the NFL postseason round rather than its nflverse week number', () => {
        // 2021 onwards: regular season 1-18, postseason 19-22
        expect(weekLabel('nfl', 19, 'postseason', 2024)).toBe('Wild Card');
        expect(weekLabel('nfl', 20, 'postseason', 2024)).toBe('Divisional');
        expect(weekLabel('nfl', 21, 'postseason', 2024)).toBe('Conference Championship');
        expect(weekLabel('nfl', 22, 'postseason', 2024)).toBe('Super Bowl');
        expect(weekLabel('nfl', 5, 'regular', 2024)).toBe('Week 5');
        expect(weekLabel('nfl', 18, 'regular', 2024)).toBe('Week 18');
    });
    test('a 17-week season shifts every round down one', () => {
        // 1999-2020: regular season 1-17, postseason 18-21 -- week 19 is the
        // DIVISIONAL round in 2019, not the Wild Card round
        expect(weekLabel('nfl', 18, 'postseason', 2019)).toBe('Wild Card');
        expect(weekLabel('nfl', 19, 'postseason', 2019)).toBe('Divisional');
        expect(weekLabel('nfl', 20, 'postseason', 2019)).toBe('Conference Championship');
        expect(weekLabel('nfl', 21, 'postseason', 2019)).toBe('Super Bowl');
        expect(weekLabel('nfl', 21, 'postseason', 2020)).toBe('Super Bowl');
        // and the 2021 boundary is the other way round
        expect(weekLabel('nfl', 18, 'postseason', 2021)).toBe('Postseason');
    });
    test('cfb and an unknown round stay generic', () => {
        expect(weekLabel('cfb', 12, 'regular')).toBe('Week 12');
        expect(weekLabel('cfb', 1, 'postseason')).toBe('Postseason');
        expect(weekLabel('nfl', 40, 'postseason', 2024)).toBe('Postseason');
        expect(weekLabel('nfl', 22, 'postseason', 2019)).toBe('Postseason');
        expect(weekLabel('nfl', null, null)).toBe('');
    });
    test('no season reads as the current era', () => {
        expect(weekLabel('nfl', 19, 'postseason')).toBe('Wild Card');
        expect(weekLabel('nfl', 22, 'postseason')).toBe('Super Bowl');
    });

    // A postseason `week` restarts at 1 in BOTH leagues, so the bare number
    // labels a bowl game / a Super Bowl "1". The CFB fixture carries exactly
    // that row, which is why this is a contract and not a hypothetical.
    test('a postseason row is named, never numbered', () => {
        const cfb = JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url)).toString());
        const post = cfb.games.data.find((g: any) => g.season_type === 'postseason');
        expect(post.week).toBe(1);
        expect(weekLabel('cfb', post.week, post.season_type)).toBe('Postseason');
        expect(weekLabel('nfl', 1, 'POST', 2026)).toBe('Wild Card');
        expect(weekLabel('nfl', 4, 'POST', 2026)).toBe('Super Bowl');
        // ESPN's week 4 is the Pro Bowl 2009-2025 and the Super Bowl before (ACC-2026-0148)
        expect(weekLabel('nfl', 3, 'POST', 2024)).toBe('Conference Championship');
        expect(weekLabel('nfl', 4, 'POST', 2024)).toBe('Pro Bowl');
        expect(weekLabel('nfl', 5, 'POST', 2024)).toBe('Super Bowl');
        expect(weekLabel('nfl', 4, 'POST', 2005)).toBe('Super Bowl');
        expect(weekLabel('nfl', 5, 'POST', 2005)).toBe('Pro Bowl');
        expect(weekLabel('nfl', 5, 'POST', 2026)).toBe('Postseason');
        // a round the league has not defined still says postseason, not "1"
        expect(weekLabel('nfl', 9, 'POST', 2026)).toBe('Postseason');
    });

    test('a regular-season row is its number, and an absent week an em dash', () => {
        expect(weekLabel('cfb', 7, 'regular')).toBe('Week 7');
        expect(weekLabel('nfl', 18, 'REG')).toBe('Week 18');
        expect(weekLabel('nfl', null, 'REG')).toBe('');
    });
});

describe('meetingLabel', () => {
    const game = {
        season: 2025, week: 11, season_type: 'regular', away_abbreviation: 'CAR', away_team: 'Carolina Panthers',
        away_points: 30, home_abbreviation: 'ATL', home_team: 'Atlanta Falcons', home_points: 27,
    };
    test('reads away-then-home, with the abbreviation and a colon separator', () => {
        expect(meetingLabel(game, 'nfl')).toBe('Week 11: CAR 30-27 ATL');
    });
    test('falls back to the full name and drops the prefix when the week is unknown', () => {
        expect(meetingLabel({ ...game, away_abbreviation: undefined, home_abbreviation: undefined }, 'nfl'))
            .toBe('Week 11: Carolina Panthers 30-27 Atlanta Falcons');
        expect(meetingLabel({ ...game, week: null }, 'nfl')).toBe('CAR 30-27 ATL');
    });
    test('takes the postseason round from the game season, not the week alone', () => {
        const post = { ...game, season_type: 'postseason', week: 19 };
        expect(meetingLabel(post, 'nfl')).toBe('Wild Card: CAR 30-27 ATL');
        expect(meetingLabel({ ...post, season: 2019 }, 'nfl')).toBe('Divisional: CAR 30-27 ATL');
    });
});

describe('the nba league', () => {
    test('is a basketball league under /nba reading the nba_stats schema', () => {
        expect(LEAGUES.nba).toMatchObject({
            slug: 'nba', sport: 'basketball', urlPrefix: '/nba', espnPath: 'nba', espnCoreLeague: 'nba',
            sdvApiBase: 'https://data.sportsdataverse.org/v1/nba_stats', sdvSchema: 'nba_stats', sdvEnabled: true,
            logoLeague: 'nba', teamCount: 30, defaultGroup: null, scoreboardQuery: '', regularSeasonWeeks: 0,
        });
        expect(LEAGUES.nba.seasons[0]).toBe(1998);
        expect(LEAGUES.nba.seasons.at(-1)).toBe(2027); // 2026-27, rolled 2026-11-03
        expect(LEAGUES.cfb.sport).toBe('football');
        expect(LEAGUES.nfl.sport).toBe('football');
        expect(LEAGUES.cfb.sdvSchema).toBe('cfb');
        expect(LEAGUES.nfl.sdvSchema).toBe('nfl');
    });
    test('splitLeague and leaguePath know the /nba prefix', () => {
        expect(splitLeague('/nba')).toEqual({ league: 'nba', rest: '/' });
        expect(splitLeague('/nba/players/1629008')).toEqual({ league: 'nba', rest: '/players/1629008' });
        expect(splitLeague('/nbax/anything')).toEqual({ league: 'cfb', rest: '/nbax/anything' });
        expect(leaguePath('nba', '/')).toBe('/nba');
        expect(leaguePath('nba', '/players/1')).toBe('/nba/players/1');
        expect(leaguePath('nba', '/nba/players/1')).toBe('/nba/players/1');
    });
    // nba/500-dark/<id>.png is a 404, and the numeric light files are stale (all stamped 2018: the Clippers' 2024 and the
    // Jazz's 2025 marks are only under the abbreviation), so both modes use the abbreviation
    test('nba logos: the abbreviation in both modes, the numeric id only for an unmapped id', () => {
        expect(teamLogoUrl('nba', 17, false)).toBe('https://a.espncdn.com/i/teamlogos/nba/500/bkn.png');
        expect(teamLogoUrl('nba', 12, false)).toBe('https://a.espncdn.com/i/teamlogos/nba/500/lac.png');
        expect(teamLogoUrl('nba', 17, true)).toBe('https://a.espncdn.com/i/teamlogos/nba/500-dark/bkn.png');
        expect(teamLogoUrl('nba', 999, false)).toBe('https://a.espncdn.com/i/teamlogos/nba/500/999.png');
        expect(teamLogoUrl('nba', 999, true)).toBe('https://a.espncdn.com/i/teamlogos/nba/500/999.png');
    });
});

// roadmap F14: the sized sources a sprite atlas loads
describe('teamLogoSrc', () => {
  test('a college special image wins, the dark map in dark mode, and is never resized', () => {
    expect(teamLogoSrc('cfb', '61', false)).toBe('/assets/img/ennui-uga.png');
    expect(teamLogoSrc('cfb', '59', true)).toBe('/assets/img/gt-old-gold-dark.png');
    expect(teamLogoSrc('cfb', '59', false, 64)).toBe('/assets/img/gt-old-gold.png');
    // no dark special for UGA: the light special, as ChartBuilder picks today
    expect(teamLogoSrc(undefined, 61, true)).toBe('/assets/img/ennui-uga.png');
  });
  test('otherwise teamLogoUrl, through the combiner when sized', () => {
    expect(teamLogoSrc('nfl', '8', true, 64)).toBe('https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/500-dark/det.png&w=64&h=64');
    expect(teamLogoSrc('cfb', '333', false, 64)).toBe('https://a.espncdn.com/combiner/i?img=/i/teamlogos/ncaa/500/333.png&w=64&h=64');
    expect(teamLogoSrc('cfb', 251, true)).toBe(teamLogoUrl('cfb', 251, true));
    expect(teamLogoSrc('nfl', 999, true, 64)).toBe('https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/500/999.png&w=64&h=64');
    expect(teamLogoSrc('nfl', '10', false, 64)).toBe('https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/500/ten.png&w=64&h=64');
  });
  test('a site-hosted WNBA logo is returned as-is, never through the combiner', () => {
    for (const id of ['2', '7', '12']) expect(teamLogoSrc('wnba', id, false, 64)).toBe(teamLogoUrl('wnba', id, false));
    expect(teamLogoSrc('wnba', '2', false, 64)).toMatch(/^\/assets\/img\/wnba\//);
  });
  test('the college special images apply to college ids only', () => {
    expect(teamLogoSrc('nfl', '61', false)).toBe('https://a.espncdn.com/i/teamlogos/nfl/500/61.png');
  });
});

describe('smallTeamLogo', () => {
  test("a league's light logo at one size; a site-hosted logo as it is", () => {
    expect(smallTeamLogo('nfl', 12)).toBe('https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/500/kc.png&w=100&h=100');
    expect(smallTeamLogo(undefined, '183')).toBe('https://a.espncdn.com/combiner/i?img=/i/teamlogos/ncaa/500/183.png&w=100&h=100');
    expect(smallTeamLogo('wnba', '2')).toBe(teamLogoUrl('wnba', '2', false));
    expect(smallTeamLogo('wnba', '15', 2002)).toBe('/assets/img/wnba/uta.png');
    expect(smallTeamLogo('wnba', '17', 2002)).toBe('/assets/img/wnba/uta.png');
    expect(smallTeamLogo('wnba', '17', 2026)).toContain('/combiner/i?img=/i/teamlogos/wnba/500/lv.png');
  });
});

// every host's resized answer was fetched on 2026-12-21 (200, 2-20 KB, against 266-677 KB for the originals)
describe('playerPhotoSrc', () => {
  test("NFL.com's photo at 150px, from either of its stores", () => {
    expect(playerPhotoSrc('nfl', '16800', 'https://static.www.nfl.com/image/upload/f_auto,q_auto/league/tdzluk4xau3arxqk9zsl'))
      .toBe('https://static.www.nfl.com/image/upload/f_auto,q_auto,w_150,c_limit/league/tdzluk4xau3arxqk9zsl');
    expect(playerPhotoSrc('nfl', '1', 'https://static.www.nfl.com/image/private/f_auto,q_auto/league/a014sgzctarbvhwb35lw'))
      .toBe('https://static.www.nfl.com/image/private/f_auto,q_auto,w_150,c_limit/league/a014sgzctarbvhwb35lw');
  });
  test("ESPN's photo through the combiner, by the roster's URL or, with none, by id", () => {
    expect(playerPhotoSrc('cfb', '1', 'https://a.espncdn.com/i/headshots/college-football/players/full/4433971.png'))
      .toBe('https://a.espncdn.com/combiner/i?img=/i/headshots/college-football/players/full/4433971.png&w=150');
    for (const none of [null, undefined, '']) expect(playerPhotoSrc('nfl', '3139477', none))
      .toBe('https://a.espncdn.com/combiner/i?img=/i/headshots/nfl/players/full/3139477.png&w=150');
  });
  test('a URL neither host would resize is served as published', () => {
    for (const url of ['https://example.com/x.png', 'https://static.www.nfl.com/image/upload/v1/league/x.png', 'https://a.espncdn.com/combiner/i?img=/i/headshots/nfl/players/full/1.png&w=96'])
      expect(playerPhotoSrc('nfl', '1', url)).toBe(url);
  });
});

describe('headshotSrc', () => {
  test('the combiner over the league headshot path', () => {
    expect(headshotSrc('cfb', '4430870', { w: 96, h: 70 })).toBe('https://a.espncdn.com/combiner/i?img=/i/headshots/college-football/players/full/4430870.png&w=96&h=70');
    expect(headshotSrc('nfl', 3139477, { w: 96, h: 70 })).toBe('https://a.espncdn.com/combiner/i?img=/i/headshots/nfl/players/full/3139477.png&w=96&h=70');
    expect(headshotSrc(undefined, '1', { w: 48, h: 48 })).toBe('https://a.espncdn.com/combiner/i?img=/i/headshots/college-football/players/full/1.png&w=48&h=48');
  });
});

describe('leagueFromLocation (client-side, e.g. the WP chart\'s logos)', () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    const at = (pathname: string) => { vi.stubGlobal('window', { location: { pathname } }); return leagueFromLocation(); };
    test('an admin preview link (/preview/<league>/...) is that league, not cfb', () => {
        expect(at('/preview/wnba/game/1')).toBe('wnba');
        expect(at('/preview/nba/game/1')).toBe('nba');
        expect(at('/preview/nfl/game/1')).toBe('nfl');
        expect(at('/preview')).toBe('cfb');
        expect(at('/preview/game/1')).toBe('cfb');
    });
    test('public paths are unchanged', () => {
        expect(at('/wnba/game/1')).toBe('wnba');
        expect(at('/game/1')).toBe('cfb');
        expect(at('/previewx/wnba/game/1')).toBe('cfb');
    });
});
