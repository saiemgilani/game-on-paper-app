// The men's college team page's neutral-court results and most needed players ('bball-neutral-results', 'bball-most-needed',
// ACC-2026-0724) and the usual gaps in its win profile, on Texas's real 2025-26 games (fixtures/README.md: team-insights-mbb-2026.json.gz).
// `expected` is what sportsdataverse-py's study code makes of the same games.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, test } from 'vitest';
import MostNeeded from '../src/components/nba/MostNeeded.astro';
import NeutralCourt from '../src/components/nba/NeutralCourt.astro';
import TeamWinProfile from '../src/components/nba/TeamWinProfile.astro';
import { isNeededFile, neededTeam, ranksWithout, savedNeeded } from '../src/utils/mostNeeded';
import { homeEdge, neutralResults } from '../src/utils/neutralCourt';
import { scheduleRows } from '../src/utils/teamSeason';
import { winProfile } from '../src/utils/winProfile';

const TEX = 251;
const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/team-insights-mbb-2026.json.gz', import.meta.url))).toString());
const SCHED = scheduleRows(F.schedule, F.gameRates, TEX);
const CROWDS = new Map<string, number | null>(F.schedule.map((g: any) => [String(g.id), g.attendance]));
const html = async (section: any, props: object, league: 'mbb' | 'nba' = 'mbb') => (await AstroContainer.create()).renderToString(section, { locals: { league, preview: true } as any, props: props as any });
const BAD = />[^<]*(NaN|undefined|null|n\/a|Infinity)/;

describe('neutral court', () => {
    const r = neutralResults(SCHED, CROWDS, 2026)!;
    test("the edge by crowd is the study's, game by game", () => {
        expect(F.expected).toHaveLength(36);
        // the ledger's margin is per-possession efficiency times possessions, so it differs from the score by rounding: compare what the court was worth
        for (const e of F.expected) {
            const g = SCHED.find((s) => s.gameId === e.game_id)!;
            const one = neutralResults([g], CROWDS, 2026)!.lines.at(-1)!;
            expect(one.margin - one.neutralMargin).toBeCloseTo(e.margin - e.neutral, 3);
        }
        expect([homeEdge(2026, 1000), homeEdge(2026, 15000)].map((v) => v.toFixed(1))).toEqual(['3.6', '6.0']);
        for (const none of [null, undefined, 0]) expect(homeEdge(2026, none)).toBeCloseTo(4.534, 3);
        expect(homeEdge(2021, 15000)).toBeCloseTo(3.154, 3); // no crowds that season, whatever the listing says
    });
    test('the lines add up, home goes down, away goes up, and neutral games do not move', () => {
        const by = Object.fromEntries(r.lines.map((l) => [l.key, l]));
        expect(['home', 'away', 'neutral'].reduce((n, k) => n + by[k].wins + by[k].losses, 0)).toBe(36);
        expect(by.home.neutralMargin).toBeLessThan(by.home.margin);
        expect(by.away.neutralMargin).toBeGreaterThan(by.away.margin);
        expect(by.neutral.neutralMargin).toBe(by.neutral.margin);
        expect(r.left).toBe(0);
        const flips = F.expected.filter((e: any) => e.margin > 0 !== e.neutral > 0).map((e: any) => e.game_id);
        expect(r.decided.map((d) => d.game.gameId)).toEqual(flips);
        expect(by.all.wins - by.all.neutralWins).toBe(r.decided.filter((d) => d.margin > 0).length - r.decided.filter((d) => d.margin < 0).length);
    });
    test('no finished game: nothing; a game without possessions is left out and counted, a neutral one needs none', () => {
        expect(neutralResults([], CROWDS, 2026)).toBeNull();
        const bare = SCHED.map((g) => ({ ...g, rates: null })), n = neutralResults(bare, CROWDS, 2026)!;
        expect(n.left).toBe(SCHED.filter((g) => g.venue !== 'neutral').length);
        expect(n.lines.map((l) => l.key)).toEqual(['neutral', 'all']);
        // every finished game without possessions is not an unplayed season
        expect(neutralResults(bare.filter((g) => g.venue !== 'neutral'), CROWDS, 2026)).toEqual({ lines: [], decided: [], left: n.left });
    });
    test('the section', async () => {
        const page = await html(NeutralCourt, { data: r, season: 2026, teamName: 'Texas Longhorns' });
        expect(page.match(/data-line="/g)).toHaveLength(4);
        expect(page).toContain('Games the home court decided');
        expect(page).toContain(`/mbb/game/${r.decided[0].game.gameId}`);
        // tipped at 9 PM ET on February 17, which is February 18 in UTC
        const night = r.decided.find((d) => d.game.date.startsWith('2026-02-18T02:00'))!;
        expect(page.split(`/mbb/game/${night.game.gameId}`)[0]).toMatch(/Feb 17<\/span>\s*<a[^>]*$/);
        expect(page).not.toMatch(BAD);
        for (const [left, words] of [[1, 'The one finished game of Texas Longhorns in 2025-26 has no play-by-play'], [3, 'None of the 3 finished games of Texas Longhorns in 2025-26 has play-by-play']] as const)
            expect((await html(NeutralCourt, { data: { lines: [], decided: [], left }, season: 2026, teamName: 'Texas Longhorns' })).replace(/\s+/g, ' ')).toContain(words);
        expect(await html(NeutralCourt, { data: null, season: 2026, teamName: 'Texas Longhorns' })).toContain('temporarily unavailable');
        expect(await html(NeutralCourt, { data: 'none', season: 2027, teamName: 'Texas Longhorns' })).toContain('no finished game');
        expect(await html(NeutralCourt, { data: { ...r, decided: [], left: 1 }, season: 2021, teamName: 'Texas Longhorns' })).toMatch(/without crowds[\s\S]*1 game without play-by-play is left out/);
    });
});

describe('most needed', () => {
    test('every team of both seasons, most needed first, nobody the team is better without', async () => {
        const saved = JSON.parse(readFileSync(new URL('../src/static/mbb-most-needed.json', import.meta.url)).toString());
        expect(saved.columns).toEqual(['id', 'name', 'mpg', 'games', 'better', 'per100', 'points']);
        for (const season of ['2026', '2027']) {
            const teams: [string, { games: number; rows: any[][] }][] = Object.entries(saved.seasons[season].teams);
            expect(teams.length).toBeGreaterThan(360);
            for (const [, t] of teams) {
                const points = t.rows.map((p) => p[6]);
                expect(points).toEqual([...points].sort((a, b) => b - a));
                expect(t.rows.length).toBeGreaterThan(0);
                expect(t.rows.length).toBeLessThanOrEqual(5);
                // the tested formula: 0.7519 of his share of the minutes times his edge over his teammates
                for (const [, name, mpg, games, better, per100, pts] of t.rows) {
                    expect(name.length).toBeGreaterThan(2);
                    expect(mpg).toBeGreaterThanOrEqual(15);
                    expect(games * 2).toBeGreaterThanOrEqual(t.games);
                    expect(pts).toBeGreaterThan(0);
                    expect(Math.abs(per100 - 0.7519 * (mpg / 40) * better)).toBeLessThan(0.06);
                }
            }
        }
        expect(isNeededFile(await savedNeeded())).toBe(true);
        expect(neededTeam(saved, 2025, TEX)).toBeUndefined();
        expect(neededTeam(saved, 2026, 999999)).toBeUndefined();
    });
    test("the rank without him, on the season's real ratings", async () => {
        const t = neededTeam(await savedNeeded(), 2026, TEX)!, ranks = ranksWithout(F.strength, TEX, t)!;
        expect(ranks.now).toBeGreaterThan(1);
        expect(ranksWithout(F.strength, 150, { ...t, players: [] })!.now).toBe(2); // Duke: adj_net_rtg_rank in the table (fixtures/team-strength-2026.json)
        expect(ranks.without).toHaveLength(t.players.length);
        for (const w of ranks.without) expect(w).toBeGreaterThanOrEqual(ranks.now);
        expect(ranksWithout(F.strength.filter((r: any) => r.team_id !== TEX), TEX, t)).toBeNull();
        // a player who missed half the season has half his absence in the rating already
        const half = { ...t, players: t.players.map((p) => ({ ...p, games: Math.ceil(t.games / 2) })) };
        expect(ranksWithout(F.strength, TEX, half)!.without[0]).toBeLessThan(ranks.without[0]);
        const page = await html(MostNeeded, { data: { ...t, ranks }, season: 2026, q: '?season=2026', teamName: 'Texas Longhorns', pages: [t.players[0].id] });
        expect(page).toContain('Rank without');
        expect(page).toContain(`/mbb/players/${t.players[0].id}?season=2026`);
        expect(page).not.toContain(`/mbb/players/${t.players[1].id}`); // no page this season
        expect(page).not.toMatch(BAD);
        for (const r of [null, undefined]) expect(await html(MostNeeded, { data: { ...t, ranks: r }, season: 2026, q: '', teamName: 'Texas Longhorns', pages: [] })).not.toContain('Rank without');
    });
});

test("the win profile: the usual gap beside the team's own in men's college only, and the sample everywhere", async () => {
    const p = winProfile(SCHED, F.opponents)!;
    expect([p.wins + p.losses, p.wins, p.losses]).toEqual([p.games, SCHED.filter((g) => g.rates?.efg_pct != null && g.teamScore! > g.oppScore!).length, SCHED.filter((g) => g.rates?.efg_pct != null && g.teamScore! < g.oppScore!).length]);
    const men = await html(TeamWinProfile, { data: p, season: 2026, teamName: 'Texas Longhorns' });
    expect(men).toContain('Usual gap');
    expect(men).toContain('+8.5'); // eFG%, the average Division I team's wins less its losses
    expect(men).toContain(`${p.wins} wins and ${p.losses} losses`);
    expect(men).not.toMatch(BAD);
    const nba = await html(TeamWinProfile, { data: p, season: 2026, teamName: 'Nets' }, 'nba');
    expect(nba).not.toContain('Usual gap');
    expect(nba).toContain(`${p.wins} wins and ${p.losses} losses`);
});
