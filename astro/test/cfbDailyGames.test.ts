// College football's daily games ('cfb-daily-games', ACC-2026-0542): utils/cfbDailyGames.ts, the page's read step and the page, on every
// committee ranking, regular season and big player season since 2014 (test/fixtures/cfb-daily-games.json.gz, from the public release files).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { getContainerRenderer } from '@astrojs/svelte/container-renderer';
import { loadRenderers } from 'astro:container';
import { render } from 'svelte/server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import ResumeGame from '../src/components/cfbplay/ResumeGame.svelte';
import DailyGamesPage from '../src/components/teamtools/DailyGames.astro';
import * as resource from '../src/resources/cfbDailyGames';
import * as sdv from '../src/resources/sdv';
import { prepareCfbDailyGames } from '../src/routes/cfbDailyGames';
import { committeeRankings, dailyGames, dailyResults, dailyRules, finishedCfbSeason, GUESSES, guessHints, higherRanked, isHigher, noDailyMoves, PICKS, QUESTIONS, rankingLabel, rankingsOf, RESUMES, yardsFloor, type DailyGames, type GameRow, type GuessPlayer, type PlayerRow, type RankRow, type Resume, type TeamIn } from '../src/utils/cfbDailyGames';
import { addDays } from '../src/utils/miniGames';
import { keptMoves, resultsText, withMove } from '../src/utils/playMoves';

const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-daily-games.json.gz', import.meta.url))).toString());
const rowsOf = <T>(name: string): T[] => raw[name].rows.map((r: unknown[]) => Object.fromEntries(raw[name].columns.map((c: string, i: number) => [c, r[i]])));
const RANKS = rowsOf<RankRow>('ranks'), GAMES = rowsOf<GameRow>('games'), PLAYERS = rowsOf<PlayerRow>('players'), TEAMS = rowsOf<resource.TeamSeasonRow>('teams');
// Python's résumé of every team in every ranking; `through` 99 is a ranking filed under the postseason
interface Expected { season: number; through: number; team: number; rank: number; won: number; lost: number; rw: number; rl: number; best: number | null; worst: number | null; pf: number; pa: number; ow: number; on: number }
const expected = new Map(rowsOf<Expected>('expected').map((r) => [`${r.season} ${r.through} ${r.team}`, r]));
const byTeam = new Map(TEAMS.map((t) => [`${t.team_id} ${t.season}`, { name: `${t.team_id}`, abbr: `${t.team_id}`, conference: t.conference! }]));
const teamIn: TeamIn = (id, season) => byTeam.get(`${id} ${season}`);
const DAY = '2026-12-24';
const deal = (day: string, teams = teamIn) => dailyGames(day, rankingsOf(day, RANKS), GAMES, PLAYERS, teams);
const all = Array.from({ length: 200 }, (_, i) => { const day = addDays(DAY, -i); return { day, rankings: rankingsOf(day, RANKS)!, games: deal(day) }; });
const player = (over: Partial<GuessPlayer> = {}): GuessPlayer => ({ name: 'A', season: 2020, team: 'ALA', conference: 'SEC', role: 'Passing', yards: 4500, tds: 40, ...over });

afterEach(() => { vi.restoreAllMocks(); });

describe('the rankings', () => {
    test('a season is over once its title game is played', () => {
        expect([finishedCfbSeason('2026-12-24'), finishedCfbSeason('2027-01-31'), finishedCfbSeason('2027-02-01')]).toEqual([2025, 2025, 2026]);
    });
    test('only finished seasons, and 2014\'s final one once', () => {
        const list = committeeRankings(RANKS, 2025);
        expect([list[0].season, list.at(-1)!.season]).toEqual([2014, 2025]);
        expect(list.filter((r) => r.final).map((r) => r.season)).toEqual(Array.from({ length: 12 }, (_, i) => 2014 + i));
        // 2014 has seven weekly rankings, the seventh also filed under the postseason; 2020's fifth is filed there alone
        expect([2014, 2020].map((s) => list.filter((r) => r.season === s).map((r) => r.week))).toEqual([[10, 11, 12, 13, 14, 15, 16], [13, 14, 15, 16, Infinity]]);
        // 2014's playoff: Alabama, Oregon, Florida State, Ohio State
        expect(list.find((r) => r.season === 2014 && r.final)!.ids.slice(0, 4)).toEqual(['333', '2483', '52', '194']);
    });
    test('a day\'s two come from different seasons, and one is a long time coming back', () => {
        const key = (r: { season: number; week: number }) => `${r.season} ${r.week}`, n = committeeRankings(RANKS, 2025).length;
        expect(all.every(({ rankings }) => rankings.resume.season !== rankings.four.season)).toBe(true);
        expect(new Set(all.slice(0, n).map(({ rankings }) => key(rankings.resume))).size).toBe(n);
        expect(rankingsOf(DAY, RANKS.filter((r) => r.season === 2025))).toBeNull();
    });
    test('a malformed ranking cannot reorder or repeat teams', () => {
        const first = RANKS.find(r => r.rank === 1 && r.season === 2014 && r.week === 10)!;
        const second = RANKS.find(r => r.rank === 2 && r.season === 2014 && r.week === 10)!;
        for (const change of [{ rank: 2 }, { rank: 26 }, { team_id: second.team_id }, { team_id: 0 }]) {
            const list = committeeRankings(RANKS.map(r => r === first ? { ...r, ...change } : r), 2025);
            expect(list[0].week).toBe(11);
        }
    });
    test('a partial final cannot relabel the prior weekly poll', () => {
        const rows = RANKS.filter(r => !(r.season === 2020 && Number(r.season_type) === 3 && r.rank === 1));
        expect(committeeRankings(rows, 2020).at(-1)).toMatchObject({ season: 2020, week: 16, final: false });
    });
    test('a malformed week cannot collide with a valid ranking', () => {
        const shifted = RANKS.filter(r => Number(r.season_type) === 3).map(r => ({ ...r, season_type: 2, week: r.week + 100 }));
        expect(committeeRankings([...RANKS, ...shifted], 2025)).toEqual(committeeRankings(RANKS, 2025));
    });
    test('its label says what it had seen', () => {
        expect([rankingLabel({ season: 2023, week: 11 }), rankingLabel({ season: 2023, week: null })]).toEqual(["The committee's ranking after week 11 of 2023", "The committee's final ranking of 2023"]);
    });
});

describe('200 days of games', () => {
    test('a day deals the same games whatever order the rows come in, and the next day others', () => {
        const back = <T>(list: T[]) => [...list].reverse();
        expect(dailyGames(DAY, rankingsOf(DAY, back(RANKS)), back(GAMES), back(PLAYERS), teamIn)).toEqual(all[0].games);
        for (const key of ['resume', 'higher', 'four'] as const) expect(all[1].games[key]).not.toEqual(all[0].games[key]);
        expect(all[1].games.player!.answer).not.toBe(all[0].games.player!.answer);
    });
    test('impossible scores and self-opponents cannot change ranked records or scoring averages', () => {
        const { rankings, games } = all[0];
        const season = rankings.resume.season;
        const originals = GAMES.filter(g => g.season === season && g.completed);
        for (const bad of [originals.map(g => ({ ...g, home_points: g.away_points })), originals.map(g => ({ ...g, away_points: -1 })),
            originals.map(g => ({ ...g, home_id: g.away_id }))]) {
            expect(dailyGames(DAY, rankings, [...GAMES, ...bad], PLAYERS, teamIn).resume).toEqual(games.resume);
        }
    });
    test('every résumé is the one Python worked out', () => {
        const at = (r: { season: number; week: number }, id: string) => expected.get(`${r.season} ${r.week === Infinity ? 99 : r.week} ${id}`)!;
        const same = (r: Resume, e: Expected) => {
            const place = (n: number | null) => (n === 999 ? 0 : n), n = e.won + e.lost;
            expect([r.won, r.lost, r.rankedWon, r.rankedLost, r.best, r.worst]).toEqual([e.won, e.lost, e.rw, e.rl, place(e.best), place(e.worst)]);
            expect([r.scored, r.allowed, r.opponents]).toEqual([e.pf / n, e.pa / n, e.ow / e.on]);
        };
        for (const { games, rankings } of all) {
            expect(games.resume!.pairs).toHaveLength(RESUMES);
            const sides = games.resume!.pairs.flat();
            expect(new Set(sides.map((s) => s.name)).size).toBe(2 * RESUMES);
            for (const s of sides) { const e = at(rankings.resume, s.name); expect(s.rank).toBe(e.rank); same(s.resume, e); }
            for (const [a, b] of games.resume!.pairs) { expect(Math.abs(a.rank - b.rank)).toBeGreaterThanOrEqual(2); expect(Math.abs(a.rank - b.rank)).toBeLessThanOrEqual(8); }
            expect(games.four!.teams.map((t) => t.rank).sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
            for (const t of games.four!.teams) { const e = at(rankings.four, t.id); expect([t.rank, t.won, t.lost, t.rankedWon, t.rankedLost]).toEqual([e.rank, e.won, e.lost, e.rw, e.rl]); }
        }
        // the higher team is as often the second as the first
        const second = all.flatMap(({ games }) => games.resume!.pairs.map(higherRanked)), share = second.filter((x) => x === 1).length / second.length;
        expect(share).toBeGreaterThan(0.45);
        expect(share).toBeLessThan(0.55);
    });
    test('higher or lower: eleven players of the FBS, no two neighbours close', () => {
        const stats = new Set(all.map(({ games }) => games.higher!.stat));
        expect(stats.size).toBe(3);
        for (const { games: { higher } } of all) {
            expect(higher!.chain).toHaveLength(QUESTIONS + 1);
            higher!.chain.forEach((s, i) => {
                expect(PLAYERS.some((r) => r.player_name === s.name && r.season === s.season && r[higher!.stat] === s.value && teamIn(String(r.team_id), s.season)?.name === s.team)).toBe(true);
                expect(s.value).toBeGreaterThanOrEqual(yardsFloor(higher!.stat));
                if (i) expect(Math.abs(s.value - higher!.chain[i - 1].value) / higher!.chain[i - 1].value).toBeGreaterThanOrEqual(0.05);
            });
        }
        const up = all.flatMap(({ games }) => Array.from({ length: QUESTIONS }, (_, i) => isHigher(games.higher!, i))), share = up.filter(Boolean).length / up.length;
        expect(share).toBeGreaterThan(0.45);
        expect(share).toBeLessThan(0.55);
    });
    test('the player is one of the last ten seasons\' biggest, once each', () => {
        const { first, last, players } = all[0].games.player!;
        expect([first, last]).toEqual([2016, 2025]);
        expect(new Set(all.map(({ games }) => games.player!.answer)).size).toBe(Math.min(200, players.length));
        expect(players.every((p) => p.season >= first && p.season <= last)).toBe(true);
        // Joe Burrow's 2019: 5,671 passing and 368 rushing yards and a 16-yard catch, 60 and 5 touchdowns; not his 2018
        expect(players.filter((p) => p.name === 'Joe Burrow')).toEqual([{ name: 'Joe Burrow', season: 2019, team: '99', conference: 'SEC', role: 'Passing', yards: 6055, tds: 65 }]);
    });
    test('a player outside the FBS that season is never dealt', () => {
        const without: TeamIn = (id, season) => (id === '99' ? undefined : teamIn(id, season));
        expect(deal(DAY, without).player!.players.some((p) => p.name === 'Joe Burrow')).toBe(false);
    });
});

describe('playing', () => {
    test('a guess says what matches, what is close and which way to go', () => {
        const h = guessHints(player(), player({ season: 2021, team: 'UGA', role: 'Rushing', yards: 4200, tds: 36 }));
        expect(h.map((x) => [x.label, x.value, x.match, x.go])).toEqual([['Season', '2020', 'close', 'higher'], ['Team', 'ALA', 'no', null], ['Conference', 'SEC', 'yes', null], ['Most yards', 'Passing', 'no', null], ['Total yards', '4,500', 'close', 'lower'], ['Total TDs', '40', 'no', 'lower']]);
        expect(guessHints(player(), player()).every((x) => x.match === 'yes' && x.go === null)).toBe(true);
    });
    const g = all[0].games, rules = dailyRules(g);
    const best = (games: DailyGames) => ({ resume: games.resume!.pairs.map(higherRanked), higher: Array.from({ length: QUESTIONS }, (_, i) => (isHigher(games.higher!, i) ? 1 : 0)), player: [games.player!.answer], four: games.four!.teams.flatMap((t, i) => (t.rank <= PICKS ? [i] : [])) });
    test('saved moves come back, and stop at the first the day does not allow', () => {
        const m = best(g);
        expect(keptMoves(rules, JSON.stringify(m))).toEqual(m);
        expect(keptMoves(rules, 'x')).toEqual(noDailyMoves());
        const wrong = g.player!.players.map((_, i) => i).filter((i) => i !== g.player!.answer);
        expect(keptMoves(rules, JSON.stringify({ resume: [0, 2], higher: Array(12).fill(1), player: [g.player!.answer, 0], four: [3, 3] }))).toEqual({ resume: [0], higher: Array(QUESTIONS).fill(1), player: [g.player!.answer], four: [3] });
        expect(keptMoves(rules, JSON.stringify({ resume: Array(9).fill(0), player: wrong, four: [0, 1, 2, 3, 4] }))).toMatchObject({ resume: Array(RESUMES).fill(0), player: wrong.slice(0, GUESSES), four: [0, 1, 2, 3] });
        // a game the day couldn't deal takes no move, and keeps the ones it has
        const without = dailyRules({ ...g, four: null }), record = JSON.stringify(m);
        expect(withMove(without, record, keptMoves(without, record), 'four', 0).record).toBeNull();
    });
    test('the résumé answer names its season, from the first pick on', () => {
        const game = g.resume!, [a, b] = game.pairs[0];
        const said = (moves: number[]) => render(ResumeGame as any, { props: { game, moves, play: () => {} } }).body.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        expect(said([higherRanked(game.pairs[0])])).toContain(`Right. In ${game.season}, Team A was No. ${a.rank} ${a.name}, Team B No. ${b.rank} ${b.name}.`);
        expect(said([])).not.toContain(String(game.season));
    });
    test('results are scores only, once a game is over', () => {
        const m = best(g), done = dailyResults(g, m);
        expect(done).toEqual({ resume: '5/5', higher: '10/10', player: '1/8', four: '4/4' });
        expect(dailyResults(g, { ...noDailyMoves(), higher: [1], four: [0] })).toEqual({ resume: null, higher: null, player: null, four: null });
        expect(dailyResults(g, { ...m, resume: m.resume.map((x) => 1 - x), player: g.player!.players.map((_, i) => i).filter((i) => i !== g.player!.answer).slice(0, GUESSES) })).toMatchObject({ resume: '0/5', player: 'X/8' });
        expect(resultsText('college football games', 'December 24, 2026', 'https://x', [{ key: 'resume', label: 'Blind résumé' }, { key: 'four', label: 'Pick the top four' }], { ...done, resume: null } as never)).toBe('Game on Paper college football games, December 24, 2026\nPick the top four: 4/4\nhttps://x');
    });
});

describe('the page', () => {
    const NOW = new Date('2026-12-25T03:00:00Z'); // 10 PM in New York on the 24th
    const astro = (search = '') => {
        const set = vi.fn(), response = { headers: new Headers(), status: 200 };
        return { set, response, Astro: { url: new URL(`https://gameonpaper.com/play${search}`), locals: {}, response, cache: { set } } as any };
    };
    const reads = () => {
        vi.spyOn(resource, 'retrieveAllRankings').mockResolvedValue(RANKS);
        vi.spyOn(resource, 'retrieveBigSeasons').mockResolvedValue(PLAYERS);
        vi.spyOn(resource, 'retrieveTeamSeasons').mockResolvedValue(TEAMS);
        return vi.spyOn(resource, 'retrieveRegularGames').mockImplementation(async (season) => GAMES.filter((g) => g.season === season));
    };
    test('reads only the two seasons it needs, names the teams, and is not kept past midnight in New York', async () => {
        const schedule = reads(), a = astro(), r = await prepareCfbDailyGames(a.Astro, NOW);
        expect(schedule.mock.calls.map(([s]) => s)).toEqual([all[0].rankings.resume.season, all[0].rankings.four.season]);
        expect([r!.day, r!.live]).toEqual([DAY, true]);
        expect(r!.games!.four!.teams.map((t) => t.id)).toEqual(all[0].games.four!.teams.map((t) => t.id));
        expect(r!.games!.player!.players.find((p) => p.name === 'Joe Burrow')!.team).toBe('LSU');
        expect(a.set.mock.calls.at(-1)![0].maxAge).toBeLessThanOrEqual(7200);
        expect(a.set.mock.calls.at(-1)![0]).toMatchObject({ swr: 0, tags: ['season', 'playoff'] });
        const b = astro('?date=2026-12-20');
        expect(await prepareCfbDailyGames(b.Astro, new Date('2026-12-24T14:00:00Z'))).toMatchObject({ day: '2026-12-20', live: false });
        expect(b.set.mock.calls.at(-1)![0].maxAge).toBe(6 * 60 * 60);
        // midnight came while the tables were read
        const c = astro();
        vi.spyOn(resource, 'retrieveTeamSeasons').mockImplementation(async () => { await new Promise((done) => setTimeout(done, 20)); return TEAMS; });
        await prepareCfbDailyGames(c.Astro, new Date('2026-12-25T04:59:59.999Z'));
        expect(c.response.headers.get('Cache-Control')).toBe('no-store');
    });
    test('a day still to come is not found; a failed read or an empty table is not kept', async () => {
        reads();
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await prepareCfbDailyGames(astro('?date=2026-12-25').Astro, NOW)).toBeNull();
        vi.spyOn(resource, 'retrieveAllRankings').mockResolvedValue([]);
        const a = astro(), r = await prepareCfbDailyGames(a.Astro, NOW);
        expect([r!.games!.resume, r!.games!.four, r!.games!.higher === null]).toEqual([null, null, false]);
        expect([a.response.status, a.response.headers.get('Cache-Control')]).toEqual([200, 'no-store']);
        expect(log.mock.calls.at(-1)![0]).toContain('nothing for resume, four');
        vi.spyOn(resource, 'retrieveAllRankings').mockRejectedValue(new Error('down'));
        const b = astro();
        expect(await prepareCfbDailyGames(b.Astro, NOW)).toEqual({ day: DAY, live: true, games: null, locked: false });
        expect([b.response.status, b.response.headers.get('Cache-Control')]).toEqual([503, 'no-store']);
    });
    test('a big season is read once, whatever stat it is big in', async () => {
        const read = vi.spyOn(sdv, 'retrieveRowsFrom').mockImplementation(async (_s, _t, q: any) => PLAYERS.filter((r) => (['pass_yards', 'rush_yards', 'rec_yards'] as const).every((s) => !q[`${s}__gte`] || (r[s] ?? 0) >= Number(q[`${s}__gte`]))) as never);
        const rows = await resource.retrieveBigSeasons();
        expect(read).toHaveBeenCalledTimes(3);
        expect(rows).toHaveLength(PLAYERS.length);
    });
    test('renders with the first game unplayed, or says the games are unavailable', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
        const render = (props: object) => container.renderToString(DailyGamesPage, { props, locals: { league: 'cfb', preview: true, flagOverrides: {} } as any, request: new Request('https://gameonpaper.com/play') } as any);
        const html = await render({ day: DAY, live: true, games: all[0].games });
        expect(html).toContain('Pair 1 of 5');
        expect(html).toContain('/play?date=2026-12-23');
        expect(await render({ day: DAY, live: true, games: null })).toContain('id="play-unavailable"');
    });
});
