// A team's season review (/team/<id>/review, 'cfb-season-review'), on the published 2025 rows of every FBS team (test/fixtures/README.md,
// cfb-season-review.json.gz), held to a second calculation in Python (`oracle`).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-season-review.json.gz', import.meta.url))).toString()) as Record<string, any>;
const oracle = raw.oracle as Record<string, Row>;
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, p.rows.map((r: unknown[]) => Object.fromEntries(p.columns.map((c: string, i: number) => [c, r[i]])))]));

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as { table: string; query: Row }[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        if (feed.fail.includes(table)) throw new Error('down');
        if (feed.empty.includes(table)) return [];
        return (DATA[table] ?? []).filter((r) => (query.season === undefined || String(r.season) === String(query.season))
            && ['home_id', 'away_id'].every((c) => query[c] === undefined || String(r[c]) === String(query[c])));
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { longestRun, luckText, returningText, seasonReview } = await import('../src/utils/seasonReview');
const { teamGames } = await import('../src/utils/teamGames');
const { prepareSeasonReview } = await import('../src/routes/teamTools');
const { default: Page } = await import('../src/components/teamtools/SeasonReview.astro');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; });
afterEach(() => { vi.restoreAllMocks(); });
function request(id: string, search = '') {
    const cache: Row[] = [];
    return { astro: { params: { id }, url: new URL(`https://gameonpaper.com/team/${id}/review${search}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const load = async (id: string, search = '') => await prepareSeasonReview(request(id, search).astro) as Exclude<Awaited<ReturnType<typeof prepareSeasonReview>>, { notFound: true }>;
const html = async (props: unknown, path = '/team/61/review?season=2025', locals: Row = {}) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb', ...locals } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);
const wl = ([w, l]: number[]) => `${w}-${l}`;

describe('every 2025 FBS team', () => {
    const season = (t: number) => (table: string, s = 2025) => DATA[table].filter((r) => r.season === s) as any[];
    const review = (id: string, current = 2026) => {
        const of = season(2025), ids = of('team_summaries', 2026);
        return seasonReview({ id, name: 'Team' }, 2025, current, teamGames(DATA.schedule as any, id), {
            log: of('adv_team_gamelog'), excitement: of('game_excitement'), summaries: of('team_summaries'), returning: of('returning_production', 2026), nextTeams: ids,
        }, (o) => o.name)!;
    };
    test('agrees with the second calculation', () => {
        expect(Object.keys(oracle)).toHaveLength(136);
        const short: [string, number][] = [];
        for (const [id, o] of Object.entries(oracle)) {
            const r = review(id), at = `team ${id}`, text = r.story.join(' '), games = o.record[0] + o.record[1];
            expect(r.record, at).toBe(wl(o.record));
            expect(r.games, at).toHaveLength(games);
            const more = o.record[0] - o.before[0];
            if (o.before[0] + o.before[1] > 0) expect(text, at).toContain(more === 0 ? `as many games as in 2024 (${wl(o.before)})` : `${r.story[1].startsWith('It ended with') ? 'Team' : 'They'} won ${Math.abs(more)} ${more > 0 ? 'more' : 'fewer'} game${Math.abs(more) === 1 ? '' : 's'} than in 2024 (${wl(o.before)})`);
            if (o.close[0] + o.close[1]) expect(text, at).toContain(`${wl(o.close)} in games decided by 8 points or fewer`);
            if (o.ranked[0] + o.ranked[1]) expect(text, at).toContain(`${wl(o.ranked)} against ranked teams`);
            else expect(text, at).toContain('played no ranked team');
            expect(text.includes('did not play in the postseason'), at).toBe(o.post === 0);
            expect([longestRun(r.games, 'W'), longestRun(r.games, 'L')], at).toEqual([o.win_run, o.loss_run]);
            expect(text, at).toContain(`by ${(Math.round(Math.abs(o.pf - o.pa) / games * 10) / 10).toFixed(1)} points a game`);
            // a tie at the top keeps the earlier game, so the value is held and not the game
            expect(r.best!.net, at).toBeCloseTo(o.best_net, 5);
            expect(r.worst!.net, at).toBeCloseTo(o.worst_net, 5);
            expect(r.wildest!.gameId, at).toBe(String(o.wild));
            const upset = o.stolen + o.given === 0 ? 'Every one of their games was won by the team that was better per play.' : `They won ${o.stolen === 0 ? 'no game' : o.stolen === 1 ? '1 game' : `${o.stolen} games`} in which the other team was better per play, and lost ${o.given === 0 ? 'none' : o.given}`;
            expect(r.played.join(' '), at).toContain(upset);
            expect(r.unitText!.match(/\d+(?=st|nd|rd|th)/g)!.map(Number), at).toEqual([o.top, o.low]);
            if (o.ret_rank === null) expect(r.returning, at).toBeNull();
            else expect(r.returning, at).toMatch(new RegExp(`That was ${o.ret_rank}(st|nd|rd|th) of ${o.ret_of} FBS teams\\.$`));
            // the luck wins are the wins over everyone, FCS opponents included; two teams have one win without play-by-play
            const luckWins = Number(/ they won (\d+)/.exec(r.luck!)![1]);
            const counted = /^In the (\d+) of their (\d+) games we have play-by-play for, their/.exec(r.luck!);
            if (counted) expect([Number(counted[2]), Number(counted[1]) < games], at).toEqual([games, true]);
            if (luckWins !== o.record[0]) { expect(counted, at).not.toBeNull(); short.push([id, o.record[0] - luckWins]); }
        }
        expect(short.map(([, by]) => by)).toEqual([1, 1]);
    });
    test('the text calls the team "they", in a finished season and in one being played', () => {
        const said = (r: NonNullable<ReturnType<typeof seasonReview>>) => [...r.story, ...r.played, r.unitText, r.luck, r.returning].filter((s) => s !== null);
        const own = (id: string) => teamGames(DATA.schedule as any, id).filter((g) => g.season === 2025);
        // no 2025 team was level on points or without a close game, so those two are made from Georgia's games
        const made = (pf: number, pa: number) => seasonReview({ id: '61', name: 'Team' }, 2025, 2026, own('61').map((g) => ({ ...g, pf, pa })), { log: [], excitement: [], summaries: [], returning: [], nextTeams: [] }, (o) => o.name)!;
        const lines = [2026, 2025].flatMap((current) => Object.keys(oracle).flatMap((id) => said(review(id, current)))).concat(said(made(20, 20)), said(made(30, 10)));
        for (const rule of ['did not play in the postseason', 'latest postseason game', 'as many games as', 'more game', 'fewer game', 'outscored opponents', 'Opponents outscored', 'allowed as many', 'None of', 'played no ranked team',
            'won every game', 'lost every game', 'winning streak', 'losing streak', 'best performance', 'Every one of|won every one of', 'better per play, and lost', 'most exciting', 'strongest part', 'games we have play-by-play for',
            'have won|has won', 'about what', 'more than (it|they) deserved', 'fewer than (it|they) deserved', 'production came back']) expect(lines.some((l) => new RegExp(rule).test(l)), rule).toBe(true);
        // "It ended with" is the season, and the Cheez-It Citrus Bowl is a name
        expect(lines.filter((l) => /(?<!-)\b(it|its|itself)\b/i.test(l.replace(/^It ended with /, '')))).toEqual([]);
        // "They" straight after "Opponents outscored them" could be the opponents
        expect(lines.filter((l) => /games decided by|games was decided by/.test(l) && !/^(Team went|None of Team's games) /.test(l))).toEqual([]);
        // nor may "They" follow a bowl's opponent, in either season state
        for (const [current, bowl] of [[2026, /^It ended with /], [2025, /^Their latest postseason game was /]] as const) {
            const next = Object.keys(oracle).map((id) => review(id, current).story).filter((s) => bowl.test(s[1])).map((s) => s[2]);
            expect(next.length).toBe(82);
            expect(next.filter((l) => !/^(Team (won|outscored|scored) |Opponents outscored Team )/.test(l))).toEqual([]);
        }
    });
});

describe('the text', () => {
    test('says the season in fixed sentences', async () => {
        const { review } = await load('61', '?season=2025');
        expect({ story: review!.story, played: review!.played, unit: review!.unitText, luck: review!.luck, returning: review!.returning }).toMatchSnapshot();
    });
    test('is in the present tense for the season being played, with nothing yet returned', async () => {
        const { season, review } = await load('61');
        expect(season).toBe(2026);
        expect(review!.done).toBe(false);
        expect(review!.story[0]).toMatch(/^georgia is \d+-\d+ in the 2026 season\.$/);
        expect(review!.returning).toBeNull();
        expect(review!.luck).toContain('they have won');
    });
    const row = (luck: number, rank: number) => ({ team_id: 1, deserved_wins: 7, luck_wins: luck, luck_wins_rank: rank, paper_index_wins: 7, paper_index_games_n: 12 });
    const own = { wins: 7, losses: 5 };
    test('calls a small gap about right, and counts from the unlucky end for an unlucky team', () => {
        expect(luckText(row(0.2, 60), 136, true, own)).toContain('about what they deserved');
        expect(luckText(row(-2, 136), 136, true, own)).toContain('2.0 fewer than they deserved, the 1st fewest of 136');
        expect(luckText({ ...row(1, 1), deserved_wins: null }, 136, true, own)).toBeNull();
        expect(luckText(undefined, 136, true, own)).toBeNull();
    });
    test('says how many games it counts when some have no play-by-play (Georgia 2004)', () => {
        const row = { team_id: 61, deserved_wins: 8.630692, luck_wins: 0.369308, luck_wins_rank: 35, paper_index_wins: 9, paper_index_games_n: 11 };
        expect(luckText(row, 118, true, { wins: 10, losses: 2 })).toMatch(/^In the 11 of their 12 games we have play-by-play for, their play was worth 8\.6 wins and they won 9: /);
    });
    test('says nothing when the count cannot fit the record (LSU 2008 went 8-5)', () => {
        const row = { team_id: 99, deserved_wins: 9.385835, luck_wins: -0.385835, luck_wins_rank: 78, paper_index_wins: 9, paper_index_games_n: 13 };
        expect(luckText(row, 120, true, { wins: 8, losses: 5 })).toBeNull();
        expect(luckText({ ...row, paper_index_wins: 7 }, 120, true, { wins: 8, losses: 5 })).toBeNull();
        expect(luckText({ ...row, paper_index_games_n: null }, 120, true, { wins: 9, losses: 4 })).toBeNull();
    });
    test('leaves returning production out for a team that left FBS', () => {
        const rows = [{ team_id: 1, off_returning: 0.5, def_returning: 0.4, overall_returning: 0.45 }];
        expect(returningText(2025, '1', rows, new Set())).toBeNull();
        expect(returningText(2025, '1', rows, new Set(['1']))).toContain('45% of their 2025 production came back in 2026: 50% on offense and 40% on defense. That was 1st of 1');
    });
    test('uses "an" before a score that is said with a vowel', () => {
        const g = { gameId: '1', season: 2025, date: '2025-12-20T20:00Z', postseason: true, site: 'neutral', opponent: { id: '2', name: 'Ohio', abbr: 'OHIO', rank: null }, rank: null, pf: 18, pa: 3, result: 'W', note: null } as const;
        const none = { log: [], excitement: [], summaries: [], returning: [], nextTeams: [] };
        const said = (pf: number) => seasonReview({ id: '1', name: 'T' }, 2025, 2026, [{ ...g, pf }], none, (o) => o.name)!.story[1];
        expect(said(18)).toBe('It ended with an 18-3 win over Ohio.');
        expect(said(81)).toBe('It ended with an 81-3 win over Ohio.');
        expect(said(17)).toBe('It ended with a 17-3 win over Ohio.');
    });
});

describe('the page', () => {
    test('shows every game with its links, the ranks and what came back', async () => {
        const props = await load('61', '?season=2025'), h = await html(props), text = shown(h);
        expect(h).toContain('data-flag="cfb-season-review"');
        expect(h.match(/data-game="/g)).toHaveLength(14);
        for (const g of props.review!.games) expect(h).toContain(`href="/game/${g.gameId}"`);
        expect(h).toMatch(new RegExp(`id="review-record"[^>]*>Record: <strong class="numeral">${props.review!.record}<`));
        for (const line of [props.review!.luck!, props.review!.returning!]) expect(text).toContain(line);
        // the tables say the rest (ACC-2026-0667): the first two sentences are left to the page's description
        for (const line of [...props.review!.story, ...props.review!.played, props.review!.unitText!]) expect(text).not.toContain(line);
        expect(h).toContain(props.review!.story[0]);
        expect(h).toMatch(/<link[^>]*rel="canonical"[^>]*\/team\/61\/review\?season=2025"/);
        expect(text).toContain('Where georgia Ranked');
        expect(text).toContain('The numbers and ranks under "Where georgia Ranked" count');
        // the adjusted pair sits under the raw one, from the summary row's own columns, and leaves the sentence about parts alone
        const row = DATA.team_summaries.find((r) => r.season === 2025 && r.team_id === 61)!;
        expect(props.review!.units.map((u) => u.label)).toEqual(['EPA/Play', 'Adj EPA/Play', 'EPA/Dropback', 'EPA/Rush', 'Success Rate']);
        expect([props.review!.units[1].off, props.review!.units[1].def]).toEqual([{ value: row.adj_off_epa.toFixed(2), rank: row.adj_off_epa_rank }, { value: row.adj_def_epa.toFixed(2), rank: row.adj_def_epa_rank }]);
        expect(h).toMatch(/minus their opponent(&#39;|')s"/);
        expect(text).not.toMatch(/NaN|undefined|null/);
    });
    test('a reader without Plus gets a card in place of the luck numbers', async () => {
        const props = await load('61', '?season=2025'), h = await html(props, undefined, { flagOverrides: { 'gop-plus': true } });
        expect(h).toContain('id="review-luck-plus"');
        expect(h).not.toContain('id="review-luck-text"');
        expect(shown(h)).not.toContain(props.review!.luck!);
        expect(h).not.toContain('play was worth');
    });
    test('says so when a season has no game, and when a read fails', async () => {
        const none = await load('61', '?season=2010');
        expect(none.review).toBeUndefined();
        expect(await html(none)).toContain('id="season-review-empty"');
        feed.fail = ['game_excitement'];
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const down = await load('61', '?season=2025');
        expect(down.review).toBeNull();
        expect(await html(down)).toContain('id="season-review-unavailable"');
    });
});

describe('the reads', () => {
    test('are whole-season tables, with the next season only for returning production and its teams', async () => {
        const { astro, cache } = request('61', '?season=2025');
        await prepareSeasonReview(astro);
        expect(held(cache)).toBe(true);
        expect(feed.calls.filter((c) => c.table !== 'schedule').map((c) => `${c.table}:${c.query.season}`).sort()).toEqual(
            ['adv_team_gamelog:2025', 'game_excitement:2025', 'returning_production:2026', 'team_summaries:2025', 'team_summaries:2026']);
    });
    test('a finished season with an empty table is an outage, and the one being played is not', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed.empty = ['game_excitement'];
        const old = request('61', '?season=2025');
        expect((await prepareSeasonReview(old.astro) as Row).review).toBeNull();
        expect(old.astro.response.status).toBe(503);
        expect(held(old.cache)).toBe(false);
        expect((await load('61', '?season=2026')).review).not.toBeNull();
    });
    test('an unknown team is a 404, and a season out of range falls back to the latest', async () => {
        expect(await prepareSeasonReview(request('999999999').astro)).toEqual({ notFound: true });
        expect((await load('61', '?season=1999')).season).toBe(2026);
    });
});
