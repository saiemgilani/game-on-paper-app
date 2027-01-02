/**
 * The Plus card on /pricing (utils/plus.ts plusCardItems) names every Plus surface and only those: a surface's words are on
 * the card exactly when the gate holds it for the same flags, and every line of the card belongs to some surface.
 */
import { describe, expect, test } from 'vitest';
import { BBALL_PLUS_FLAGS, FLAGS } from '../src/utils/features';
import { CFB_FLAGGED_TEAM_CATEGORIES, METRIC_YEAR, NFL_FLAGGED_TEAM_CATEGORIES } from '../src/utils/constants';
import { CHART_PRESETS, presetUrl } from '../src/utils/chartPresets';
import { turnoverLuckGated } from '../src/utils/fiveFactors';
import { BBALL_EXPORT_FLAG, BBALL_MY_TEAMS_FLAG, BBALL_PLUS_PARTS, CFB_BOARD_PLUS_FLAGS, FOOTBALL_PLUS_PAGES, FOOTBALL_PLUS_PARTS, isPlusGatedPage, isPlusPlayerPath, PLUS_EXPORT_LEAGUES, PLUS_LEAGUE_NAMES, plusMark, plusTeaserPage, PLUS_BOARD_VIEWS, PLUS_ONLY_NAMES, PLUS_ONLY_PAGES, PLUS_NFL_TEAM_BOARD_NAMES, PLUS_NFL_TEAM_BOARDS, PLUS_TEAM_BOARDS, plusCardItems, SAVED_TEAM_LEAGUES } from '../src/utils/plus';
import { STAR_LEAGUES } from '../src/utils/starredPlayers';

/** Every flag on (Plus launched included) except `off`. */
const flagsBut = (off: readonly string[]) => Object.fromEntries(Object.keys(FLAGS).map((f) => [f, !off.includes(f)]));
const card = (off: readonly string[] = []) => {
    const o = flagsBut(off);
    return plusCardItems((f) => o[f] ?? false);
};
const page = (...urls: string[]) => (off: readonly string[]) => urls.every((url) => {
    const u = new URL(url, 'https://gameonpaper.com');
    return isPlusGatedPage(u.pathname, { flagOverrides: flagsBut(off) }, u.searchParams);
});
const always = () => true;
const flagOf = (list: readonly (readonly [string, string])[], slug: string) => list.find(([c]) => c === slug)![1];
const boardName = (slug: string) => slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const WAR = BBALL_PLUS_PARTS['WAR and impact beyond BPM'];
/** A per-league /plus piece's surface: the flags that take its league away (none for college football). */
const pieceOff = (l: string, bballFlag: string) => {
    const off = l === 'cfb' ? [] : l === 'nfl' ? ['nfl'] : [l, bballFlag];
    return { plus: (o: readonly string[]) => !off.some((f) => o.includes(f)), off };
};

/** The page or pages that carry each part of FOOTBALL_PLUS_PARTS: the lock must hold the part on every one of them. */
const FOOTBALL_PART_PAGES: Record<string, string[]> = {
    'cfb-unit-battles': ['/battles'], 'cfb-field-matchup': ['/field-matchup'], 'cfb-daily-games': ['/play'],
    'cfb-schedule-strength': ['/schedule-strength'], 'cfb-role-changes': ['/roles'], 'cfb-team-styles': ['/styles'], 'cfb-travel': ['/travel'],
    'cfb-talent-results': ['/talent'], 'cfb-stay-or-go': ['/stay-or-go'], 'cfb-stadiums': ['/stadiums'], 'cfb-territory': ['/territory'], 'cfb-hometowns': ['/hometowns'],
    'cfb-conference-compare': ['/conference/sec'], 'cfb-all-time-roster': ['/all-time-roster'],
    'team-epa-timeline': ['/team/61', '/nfl/team/12', '/charts/team-epa', '/nfl/charts/team-epa'], 'team-history': ['/team/61/history', '/nfl/team/12/history'],
    'team-compare': ['/teams/compare', '/nfl/teams/compare'], 'nfl-team-tendencies': ['/nfl/year/2025/team/12'],
    'cfb-playoff-formats': ['/playoff/formats'], 'cfb-schedule-swap': ['/schedule-swap'], 'cfb-rank-builder': ['/rankings/build'], 'cfb-realignment': ['/realignment'],
    'cfb-title-paths': ['/conferences/paths'], 'cfb-milestones': ['/milestones'],
    'cfb-portal-totals': ['/portal'], 'cfb-transfer-classes': ['/transfers'], 'cfb-roster-continuity': ['/continuity'], 'cfb-roster-board': ['/rosters'], 'cfb-team-pulse': ['/team/61'],
    'cfb-coach-wins': ['/head-coaches'],
    // Plus whole (utils/plus.ts isPlusBoardView)
    'cfb-coach-records': ['/head-coaches/records', '/head-coaches/kirby-smart'], 'cfb-coach-recent': ['/head-coaches/recent'], 'cfb-coach-hot-seat': ['/head-coaches/hot-seat'], 'cfb-coach-compare': ['/head-coaches/compare'],
    'cfb-draft-pipeline': ['/draft'], 'cfb-high-schools': ['/high-schools'], 'cfb-freshman-classes': ['/recruiting'],
    'player-pass-direction': ['/players/4433971', '/nfl/players/4433971'], 'cfb-player-careers': ['/players/4433971'], 'player-profile-tiles': ['/players/4433971', '/nfl/players/4433971'], 'cfb-player-schedule-adjustment': ['/players/4433971'],
    // a section of the transfer classes page, so that page's own flag holds it
    'cfb-transfer-players': ['/transfers'],
};
const PART_PAGE_FLAG: Record<string, string> = { 'cfb-transfer-players': 'cfb-transfer-classes' };
const words = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** What Plus sells: whether it is Plus under the flags `off` leaves on, the flags that take it away, and the card's words for it. */
const SURFACES: { what: string; base?: string[]; plus: (off: readonly string[]) => boolean; off: string[]; words: RegExp }[] = [
    // /plus/**: Plus by path, every viewer
    // per league: college football always, the NFL with its site, a basketball league with its site and the piece's own flag
    ...PLUS_EXPORT_LEAGUES.map((l) => ({ what: `CSV export, ${l}`, ...pieceOff(l, BBALL_EXPORT_FLAG), words: new RegExp(`^CSV export.*\\b${PLUS_LEAGUE_NAMES[l]}\\b.*game pages, for personal use$`) })),
    ...SAVED_TEAM_LEAGUES.map((l) => ({ what: `My teams sync, ${l}`, ...pieceOff(l, BBALL_MY_TEAMS_FLAG), words: new RegExp(`^My teams.*\\b${PLUS_LEAGUE_NAMES[l]}\\b.*synced`) })),
    ...STAR_LEAGUES.map((l) => ({ what: `starred players sync, ${l}`, ...(() => { const off = [l, 'bball-starred-players', 'starred-players-sync']; return { plus: (o: readonly string[]) => !off.some((f) => o.includes(f)), off }; })(), words: new RegExp(`^starred.*\\b${PLUS_LEAGUE_NAMES[l]}\\b.*synced`) })),
    { what: 'alerts', plus: (o) => !o.includes('follow-alerts'), off: ['follow-alerts'], words: /^alerts for the teams and players you follow/ },
    { what: 'fourth-down history, college', plus: always, off: [], words: /^the searchable fourth-down decision history for college football/ },
    // the free college Fourth Downs board off: the FBS season board is Plus's alone (with it on, see the test below)
    { what: 'fourth-down history, FBS season board', base: ['cfb-fourth-downs'], plus: (off) => !off.includes('cfb-plus-fourth-downs'), off: ['cfb-plus-fourth-downs'], words: /fourth-down.*every FBS team/ },
    { what: 'fourth-down history, NFL view', plus: (off) => !off.includes('nfl-fourth-down'), off: ['nfl-fourth-down'], words: /fourth-down.*the NFL \(/ },
    // the public pages the gate holds
    ...PLUS_TEAM_BOARDS.map((slug) => ({ what: `college ${slug}`, plus: page(`/year/2025/teams/${slug}`), off: [flagOf(CFB_FLAGGED_TEAM_CATEGORIES, slug)], words: new RegExp(`^the .*${boardName(slug)}.* college team boards?$`) })),
    ...PLUS_NFL_TEAM_BOARDS.map((slug) => ({ what: `NFL ${slug}`, plus: page(`/nfl/year/2025/teams/${slug}`), off: [flagOf(NFL_FLAGGED_TEAM_CATEGORIES, slug)], words: new RegExp(`^the .*${PLUS_NFL_TEAM_BOARD_NAMES[slug]}.* NFL team boards?$`) })),
    { what: 'season turnover rows, college', plus: (off) => turnoverLuckGated('cfb', 2025, { flagOverrides: flagsBut(off) }), off: ['cfb-turnover-luck'], words: /turnover luck, which leave the free college/ },
    { what: 'season turnover rows, NFL', plus: (off) => turnoverLuckGated('nfl', 2025, { flagOverrides: flagsBut(off) }), off: ['nfl-turnover-luck'], words: /turnover luck, which leave the free (college and )?NFL team pages/ },
    { what: 'NGS weekly boards', plus: page('/nfl/year/2025/ngs/passing?week=1'), off: ['nfl-ngs'], words: /weekly NFL Next Gen Stats/ },
    { what: 'live games', plus: page('/watch', '/nfl/watch'), off: ['football-game-watch'], words: /^the live games page$/ },
    { what: 'game finder', plus: page('/games/find', '/nfl/games/find', '/nba/games/find', '/wbb/games/find'), off: ['game-finder'], words: /^the game finder$/ },
    // one page under one of two names: 'season-finder-v2' makes Season Search the Season Finder
    { what: 'Season Search', base: ['season-finder-v2'], plus: page('/search/seasons'), off: ['stat-search'], words: /^Season Search$/ },
    { what: 'Season Finder', plus: page('/search/seasons', '/nfl/search/seasons'), off: ['stat-search'], words: /^the Season Finder$/ },
    { what: 'Team Season Finder', plus: page('/search/team-seasons', '/nfl/search/team-seasons'), off: ['team-season-finder'], words: /^the Team Season Finder$/ },
    { what: 'all-time boards', plus: page('/all-time/players/passing'), off: ['all-time-leaderboards'], words: /all-time player boards/ },
    // the leaders boards' all-time views (ACC-2026-0450); one season is free
    { what: 'all-time team boards', plus: page('/leaders/teams', '/nfl/leaders/teams?view=programs'), off: ['team-leaders'], words: /^Team Leaders for one season, all time and by program$/ },
    { what: 'Team Leaders, one season', plus: page('/leaders/teams?season=2025', '/nfl/leaders/teams?season=2025'), off: ['team-leaders'], words: /^Team Leaders for one season/ },
    // the season boards' extra columns and past seasons: public boards, so nothing but Plus itself takes the line away
    { what: 'stats boards in full', plus: (off) => ['/year/2025/teams/offensive', '/nfl/year/2025/players/passing'].every((p) => isPlusPlayerPath(p, (f) => f === 'gop-plus' && !off.includes(f))), off: [], words: /^every column of the football team and player stats boards/ },
    { what: 'coach careers and past seasons', plus: page('/coaches/pace', '/nfl/coaches/fourth-downs', '/year/2024/coaches/pace'), off: ['coaches'], words: /^every football head coach on the coach boards/ },
    { what: 'all-time special teams boards', plus: page('/leaders/special-teams', '/nfl/leaders/special-teams?view=punting'), off: ['special-teams-leaders'], words: /^the all-time special teams boards$/ },
    { what: 'all-time coach seasons', plus: (off) => !off.includes('coach-all-time') && page('/coaches/pace?view=seasons', '/nfl/coaches/splits?view=seasons')(off), off: ['coach-all-time'], words: /^the all-time coach season boards$/ },
    // basketball's (ACC-2026-0360): its own flag, and a league whose pages are live (with every league off each board is the 404)
    { what: 'basketball all-time boards', plus: page('/nba/all-time/players/pts', '/wbb/all-time/players/pts_pg'), off: ['bball-all-time'], words: /^the basketball career boards$/ },
    { what: 'basketball all-time boards, no league live', plus: page('/nba/all-time/players/pts'), off: ['nba', 'wnba', 'mbb', 'wbb'], words: /^the basketball career boards$/ },
    { what: 'Form page', plus: page('/year/2026/form', '/nfl/year/2026/form', '/form'), off: ['form'], words: /^the Form page$/ },
    { what: 'Usage boards', plus: page('/year/2025/players/usage', '/nfl/year/2025/players/usage'), off: ['usage-leaderboard'], words: /^the player Usage boards$/ },
    // a section of the free college player page (utils/plus.ts isPlusPlayerPath), not a page the gate holds
    { what: 'college player WAR', plus: (off) => isPlusPlayerPath('/players/4433971', (f) => f === 'cfb-player-war' && !off.includes(f)), off: ['cfb-player-war'], words: /^wins above replacement on college football player pages$/ },
    { what: 'NFL player WAR', plus: (off) => isPlusPlayerPath('/nfl/players/3139477', (f) => f === 'nfl-player-war' && !off.includes(f)), off: ['nfl-player-war'], words: /^wins above replacement on NFL player pages$/ },
    { what: 'college running value', plus: (off) => isPlusPlayerPath('/players/4433971', (f) => f === 'cfb-running-value' && !off.includes(f)), off: ['cfb-running-value'], words: /^running value by game on college football player pages$/ },
    { what: 'college similar seasons', plus: (off) => isPlusPlayerPath('/players/4433971', (f) => f === 'cfb-similar-seasons' && !off.includes(f)), off: ['cfb-similar-seasons'], words: /^the full list of similar seasons on college football player pages$/ },
    { what: 'similar team seasons', plus: (off) => ['/year/2025/team/61', '/nfl/year/2025/team/12'].every((p) => isPlusPlayerPath(p, (f) => f === 'similar-team-seasons' && !off.includes(f))), off: ['similar-team-seasons'], words: /^the longer list of similar seasons on football team pages$/ },
    { what: 'college player score', plus: (off) => isPlusPlayerPath('/players/4433971', (f) => f === 'cfb-player-scores' && !off.includes(f)), off: ['cfb-player-scores'], words: /^what each college football player score is made of$/ },
    { what: 'college position rooms', plus: (off) => isPlusPlayerPath('/rooms', (f) => f === 'cfb-position-rooms' && !off.includes(f)), off: ['cfb-position-rooms'], words: /^the numbers and players behind each college football position room$/ },
    { what: 'college player lists', plus: (off) => isPlusPlayerPath('/players/positions/qb', (f) => f === 'cfb-player-lists' && !off.includes(f)), off: ['cfb-player-lists'], words: /^the full lists of college football players by position$/ },
    { what: 'college movers', plus: (off) => isPlusPlayerPath('/movers', (f) => f === 'cfb-movers' && !off.includes(f)), off: ['cfb-movers'], words: /^the college football players changing most on Movers$/ },
    // the projections and lines: Plus whole, each page under every flag that makes it one
    ...PLUS_ONLY_NAMES.flatMap(([path, name]) => PLUS_ONLY_PAGES[path].map((gone) => ({ what: `${path}, ${gone} off`, plus: page(path), off: [gone], words: new RegExp(`^football projections and lines: (.*(, | and ))?${words(name)}(,| and |$)`) }))),
    // the grouped football lines: every part is on the card exactly while its page's lock holds it
    ...Object.entries(FOOTBALL_PLUS_PARTS).flatMap(([opening, parts]) => parts.flatMap(([flag, name, needs]) => [flag, ...(needs ? [needs] : [])].map((gone) => ({
        what: `football ${flag}, ${gone} off`,
        plus: (off: readonly string[]) => ![flag, needs].some((f) => f && off.includes(f)) && FOOTBALL_PART_PAGES[flag].every((path) => isPlusPlayerPath(path, (f) => f === (PART_PAGE_FLAG[flag] ?? flag) && !off.includes(f)) || page(path)(off)),
        off: [gone], words: new RegExp(`^${words(opening)}(.*(, | and ))?${words(name)}(,| and |$)`),
    })))),
    ...['nfl-coordinators', 'nfl'].map((off) => ({ what: `NFL coordinators, ${off} off`, plus: (gone: readonly string[]) => !gone.includes('nfl') && isPlusPlayerPath('/nfl/coordinators', (f) => f === 'nfl-coordinators' && !gone.includes(f)), off: [off], words: /^the talent each NFL coordinator had and how the unit did against it$/ })),
    ...([['review', 'cfb-season-review', 'cfb-win-path'], ['wins', 'cfb-win-path', 'cfb-season-review']] as const).map(([part, flag, other]) => (
        { what: `college deserved wins, /team/<id>/${part}`, base: [other], plus: (off: readonly string[]) => isPlusPlayerPath(`/team/61/${part}`, (f) => f === flag && !off.includes(f)), off: [flag], words: /^how many games each college football team deserved to win, on its season pages$/ })),
    { what: 'college rankings views', plus: page('/rankings?view=movement', '/rankings?view=volatility', '/rankings?view=gop'), off: ['rankings-analytics'], words: /^the college poll Movement, Volatility and GoP vs Polls views$/ },
    ...['rankings-analytics', 'nfl'].map((off) => ({ what: `GoP Power Rankings, ${off} off`, plus: page('/nfl/rankings'), off: [off], words: /^the NFL GoP Power Rankings$/ })),
    { what: 'chart builder Plus stats', plus: page('/charts/builder?x=early_down_EPA_off'), off: [], words: /chart builder's advanced efficiency stats/ },
    { what: 'ready-made Plus charts', plus: page(...CHART_PRESETS.filter((c) => c.plus).map((c) => presetUrl('cfb', 2025, c))), off: ['chart-builder-v2', 'chart-presets'], words: /two of its ready-made charts/ },
    { what: 'chart builder players', plus: page('/charts/builder?entity=player'), off: ['chart-builder-v2', 'chart-builder-players'], words: /and player charts/ },
    { what: 'league shot map', plus: page('/nba/shots'), off: ['bball-league-shots', 'bball-shot-filters'], words: /^basketball .*the shot finder/ },
    { what: 'multi-year impact', plus: page('/nba/players/multi-year'), off: WAR, words: /^basketball .*WAR and impact/ },
    { what: 'WAR and POE boards', plus: page('/nba/leaderboards?board=value', '/nba/leaderboards?board=poe'), off: WAR, words: /^basketball .*WAR and impact/ },
    // the Lineups board has no flag of its own: with every lineup section off it is still Plus, so the card still names lineups
    { what: 'lineups board', plus: page('/nba/leaderboards?board=lineups'), off: ['bball-lineups', 'bball-lineup-finder', 'bball-wall-group', 'bball-ingame-lineups', 'bball-lineup-shotchart'], words: /^basketball .*lineups/ },
    { what: 'lineups board, boards off', plus: page('/nba/leaderboards?board=lineups'), off: ['bball-lineups', 'bball-lineup-finder', 'bball-wall-group', 'bball-ingame-lineups', 'bball-lineup-shotchart', 'bball-leaderboards-v2'], words: /^basketball .*lineups/ },
    // the NFL site off: its route is the 404, so neither the gate nor the card sells an NFL page
    ...PLUS_NFL_TEAM_BOARDS.map((slug) => ({ what: `NFL ${slug}, NFL off`, plus: page(`/nfl/year/2025/teams/${slug}`), off: ['nfl'], words: new RegExp(`^the .*${PLUS_NFL_TEAM_BOARD_NAMES[slug]}.* NFL team boards?$`) })),
    { what: 'season turnover rows, NFL off', plus: (off) => turnoverLuckGated('nfl', 2025, { flagOverrides: flagsBut(off) }), off: ['nfl'], words: /turnover luck, which leave the free (college and )?NFL team pages/ },
    { what: 'NGS weekly boards, NFL off', plus: page('/nfl/year/2025/ngs/passing?week=1'), off: ['nfl'], words: /weekly NFL Next Gen Stats/ },
    { what: 'basketball, no league live', plus: page('/nba/shots'), off: ['nba', 'wnba', 'mbb', 'wbb'], words: /^basketball/ },
];

const csv = (items: string[]) => items.find((l) => l.startsWith('CSV export'));
const myTeams = (items: string[]) => items.find((l) => l.startsWith('My teams'));

describe('the football projections and lines (PLUS_ONLY_PAGES)', () => {
    const paths = Object.keys(PLUS_ONLY_PAGES);
    test('every one is named on the card', () => expect(PLUS_ONLY_NAMES.map(([p]) => p).sort()).toEqual([...paths].sort()));
    test.each(paths)('%s: gated whole once Plus launched, with no teaser, and untouched before', (path) => {
        const on = { flagOverrides: flagsBut([]) }, before = { flagOverrides: flagsBut(['gop-plus']) };
        for (const p of [path, `${path}/`]) {
            expect(isPlusGatedPage(p, on), p).toBe(true);
            expect(plusTeaserPage(p, on), p).toBe(false);
            expect(isPlusGatedPage(p, before), p).toBe(false);
        }
        expect(plusMark(path, on)).toBe(' (Plus)');
        expect(plusMark(path, before)).toBe('');
    });
    test('the basketball trackers stay as they are', () => {
        for (const l of ['nba', 'wnba', 'mbb', 'wbb']) expect(isPlusGatedPage(`/${l}/predictions`, { flagOverrides: flagsBut([]) }), l).toBe(false);
    });
});

describe('the views of a partly free board that are Plus (PLUS_BOARD_VIEWS)', () => {
    const all = { flagOverrides: flagsBut([]) }, gated = (url: string, o: object = all) => page(url)([]) && isPlusGatedPage(new URL(url, 'https://x.com').pathname, o, new URL(url, 'https://x.com').searchParams);
    test.each(Object.entries(PLUS_BOARD_VIEWS))('%s: its own address and this season are free, a past season and each pick are not', (path, { flag, params }) => {
        for (const q of ['', `?season=${METRIC_YEAR}`, '?sort=x&dir=asc', '?utm_source=x', '?season=']) expect(isPlusGatedPage(path, all, new URLSearchParams(q)), q).toBe(false);
        for (const q of [`season=${METRIC_YEAR - 1}`, 'season=all', ...params.map((p) => `${p}=x`)]) {
            expect(gated(`${path}?${q}`), q).toBe(true);
            expect(isPlusGatedPage(path, { flagOverrides: flagsBut([flag]) }, new URLSearchParams(q)), `${q}, ${flag} off`).toBe(false);
            expect(isPlusGatedPage(path, { flagOverrides: flagsBut(['gop-plus']) }, new URLSearchParams(q)), `${q}, before Plus`).toBe(false);
        }
        expect(isPlusPlayerPath(path, (f) => f === flag), 'the board reads the entitlement').toBe(true);
    });
    test('the default view spelled out is the board', () => {
        for (const u of ['/rooms?view=rooms', '/talent?view=team']) expect(isPlusGatedPage(u.split('?')[0], all, new URLSearchParams(u.split('?')[1])), u).toBe(false);
    });
    test("this season's coach boards are free, the careers and past seasons are not, and they answer with a teaser", () => {
        for (const lg of ['', '/nfl']) {
            expect(isPlusGatedPage(`${lg}/year/${METRIC_YEAR}/coaches/pace`, all)).toBe(false);
            for (const p of [`${lg}/coaches/pace`, `${lg}/year/2019/coaches/fourth-downs`]) {
                expect(isPlusGatedPage(p, all), p).toBe(true);
                expect(plusTeaserPage(p, all), p).toBe(true);
                expect(isPlusGatedPage(p, { flagOverrides: flagsBut(['gop-plus']) }), p).toBe(false);
            }
        }
    });
});

describe('the Plus card (plusCardItems)', () => {
    test('ACC-2026-0177: the pages lead, and the CSV export comes last, for personal use', () => {
        const items = card();
        expect(items[0]).toMatch(/^the searchable fourth-down decision history/);
        expect(items.at(-1)).toBe(csv(items));
        expect(items.at(-1)).toMatch(/, for personal use$/);
    });

    test.each(SURFACES)('$what: on the card exactly when Plus holds it', ({ base = [], plus, off, words }) => {
        expect(plus(base), 'every other flag on: it is Plus').toBe(true);
        expect(card(base).some((l) => words.test(l)), 'every other flag on: the card names it').toBe(true);
        const less = [...base, ...off];
        expect(card(less).some((l) => words.test(l)), `with ${less.join(', ') || 'nothing'} off`).toBe(plus(less));
    });

    test('the FBS fourth-down season board is not sold while the free college Fourth Downs board shows the same read', () => {
        expect(card().join(' | ')).not.toContain('every FBS team');
        expect(page('/year/2025/teams/fourth-downs')([]), 'the free board stays free').toBe(false);
    });

    test('every line of the card is some surface\'s', () => {
        for (const line of [...card(), ...card(['cfb-fourth-downs'])]) expect(SURFACES.some((s) => s.words.test(line)), line).toBe(true);
    });

    test('every basketball Plus section is named by its own part, once its league is live, and none without one', () => {
        const parts = Object.entries(BBALL_PLUS_PARTS);
        for (const f of BBALL_PLUS_FLAGS) expect(parts.some(([, flags]) => flags.includes(f)), `${f} belongs to a part`).toBe(true);
        for (const [name, flags] of parts) {
            for (const f of flags) {
                // 'mbb' and 'bball-bracketology' are the tournament odds' page, 'bball-compare' the career charts', 'bball-team-season' the win
                // profile's (plus.ts BBALL_PART_PAGE)
                const line = plusCardItems((x) => x === 'nba' || x === 'mbb' || x === 'bball-bracketology' || x === 'bball-compare' || x === 'bball-team-season' || x === f).find((l) => l.startsWith('basketball '));
                expect(line, f).toBe(`basketball ${name}`);
            }
            // every other flag on: the part's name drops out with its own flags
            expect(card(flags).filter((l) => l.startsWith('basketball')).join(' | '), name).not.toMatch(new RegExp(`(basketball |, | and )${name.replace(/[/()]/g, '\\$&')}(,| and|$)`));
        }
        expect(card([...BBALL_PLUS_FLAGS, 'bball-leaderboards-v2', 'bball-playoff-scorers', 'bball-draft-board']).some((l) => l.startsWith('basketball'))).toBe(false);
    });

    test('every page the football locks hold is named on the card, and every named part has a page', () => {
        const named = new Set(Object.values(FOOTBALL_PLUS_PARTS).flat().map(([flag]) => flag));
        expect(Object.keys(FOOTBALL_PART_PAGES).sort()).toEqual([...named].sort());
        // a flag that holds a page and is on no line would be a paid part the card never sold: with that flag alone, some line names it
        for (const flag of new Set([...Object.values(CFB_BOARD_PLUS_FLAGS), ...FOOTBALL_PLUS_PAGES.flatMap(([, flags]) => flags), ...Object.values(PLUS_BOARD_VIEWS).map((v) => v.flag)])) {
            if (flag === 'gop-plus') continue; // the stats boards, on the card whatever else is on
            const alone = (f: string) => f === flag || f === 'nfl';
            expect(plusCardItems(alone).join(' | '), flag).not.toBe(plusCardItems((f) => f === 'nfl').join(' | '));
        }
    });

    test('the NFL drops out of the football lines with the NFL site off', () => {
        const items = card(['nfl', BBALL_EXPORT_FLAG, BBALL_MY_TEAMS_FLAG]);
        expect(csv(items)).toBe('CSV export of the play-by-play and box score from college football game pages, for personal use');
        expect(myTeams(items)).toBe('My teams on the college football scoreboards synced to your account');
        expect(items[0]).not.toContain('NFL');
    });

    test('ACC-2026-0360: a basketball league joins the export and My teams lines with its site and the piece\'s own flag, each alone', () => {
        expect(csv(card())).toBe("CSV export of the play-by-play and box score from college football, NFL, NBA, WNBA, men's college basketball and women's college basketball game pages, for personal use");
        expect(myTeams(card())).toBe("My teams on the college football, NFL, NBA, WNBA, men's college basketball and women's college basketball scoreboards synced to your account");
        // the export flag off: basketball leaves the export line only
        expect(csv(card([BBALL_EXPORT_FLAG]))).toBe('CSV export of the play-by-play and box score from college football and NFL game pages, for personal use');
        expect(myTeams(card([BBALL_EXPORT_FLAG]))).toContain('NBA');
        // the My teams flag off: basketball leaves the My teams line only
        expect(myTeams(card([BBALL_MY_TEAMS_FLAG]))).toBe('My teams on the college football and NFL scoreboards synced to your account');
        expect(csv(card([BBALL_MY_TEAMS_FLAG]))).toContain('NBA');
        // one league's site off: that league leaves both lines (\b: "NBA" inside "WNBA" does not count)
        for (const line of [csv(card(['nba'])), myTeams(card(['nba']))]) expect(line).not.toMatch(/\bNBA\b/);
        for (const line of [csv(card(['mbb'])), myTeams(card(['mbb']))]) expect(line).not.toMatch(/\bmen's college basketball/);
    });
});
