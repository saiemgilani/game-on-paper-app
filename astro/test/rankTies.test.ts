// Rank ties from the column (formatRank's `ties`): since cfbfastR-cfb-data #219 the college team summaries rank ties by
// `min` (1, 2, 2, 4), so a tied rank no longer carries the averaged x.5 that formatRank read a tie from; a view with the
// rank's whole column passes its ties. The basketball tables still average: both conventions read "T-<best place>".
// Real rows only: fixtures/cfb-team-summaries-2025-min-ranks.json (fixtures/README.md) and the 2024-25 college coach
// tables (bball-college-coaches-2025.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import { formatRank, rankTies, tiedRanks, tiesOfRow } from '../src/utils/misc';
import { teamNeighborLists } from '../src/utils/neighbors';
import type { CoachRow } from '../src/utils/coaches';
import { locals } from './helpers/tables';

type Row = Record<string, any>;
const cfb: Row[] = JSON.parse(readFileSync(new URL('./fixtures/cfb-team-summaries-2025-min-ranks.json', import.meta.url), 'utf8'));
const team = (name: string) => cfb.find((r) => r.pos_team === name)!;
type LeagueFixture = { season: number; seasons: CoachRow[]; careers: CoachRow[] };
const college: { mbb: LeagueFixture; wbb: LeagueFixture } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/bball-college-coaches-2025.json.gz', import.meta.url))).toString());

/** How many rows of `rows` share each value of `col`. */
const counts = (rows: Row[], col: string) => {
    const c = new Map<number, number>();
    for (const r of rows) if (typeof r[col] === 'number') c.set(r[col], (c.get(r[col]) ?? 0) + 1);
    return c;
};

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

describe('formatRank', () => {
    test('without ties: as before (an averaged x.5 is a tie, a whole rank is not)', () => {
        expect(formatRank(6)).toBe('6');
        expect(formatRank(12.5)).toBe('T-12');
        expect(formatRank(1)).toBe('1');
        for (const v of [null, undefined, 0, Number.NaN]) expect(formatRank(v as number | null | undefined)).toBe('N/A');
        // ties with no entry for the rank changes nothing; neither does a missing one
        expect(formatRank(6, new Map([[7, 6]]))).toBe('6');
        expect(formatRank(6, null)).toBe('6');
        // the column in hand does not prove an x.5's place (four at 8-11 are 9.5; a filter or cap hid one): no marker
        expect(formatRank(9.5, tiedRanks([1, 2, 9.5, 9.5, 12], 'cfb'))).toBe('9');
        expect(formatRank(null, new Map([[6, 6]]))).toBe('N/A');
    });

    test('CFB 2025 min ranks (post-#219): a rank its column shares reads T-, every other plain', () => {
        for (const col of ['turnovers_off_rank', 'explosive_off_rank']) {
            const ties = tiedRanks(cfb.map((r) => r[col]), 'cfb');
            const n = counts(cfb, col);
            for (const r of cfb) {
                if (r[col] == null) continue;
                const want = n.get(r[col])! > 1 ? `T-${r[col]}` : String(r[col]);
                expect(formatRank(r[col], ties), `${r.pos_team} ${col}`).toBe(want);
            }
        }
        // the bug: Memphis and UTSA share 12th in giveaways (released 12.5, "T-12"); the min rank alone prints "12"
        expect(team('Memphis').turnovers_off_rank_released).toBe(12.5);
        expect(team('Memphis').turnovers_off_rank).toBe(12);
        expect(formatRank(team('Memphis').turnovers_off_rank)).toBe('12');
        const ties = tiedRanks(cfb.map((r) => r.turnovers_off_rank), 'cfb');
        expect(formatRank(team('Memphis').turnovers_off_rank, ties)).toBe('T-12');
        expect(formatRank(team('UTSA').turnovers_off_rank, ties)).toBe('T-12');
        // a three-way tie the average method left whole (7), so it never read as one: Penn State, Utah State, Army
        for (const name of ['Penn State', 'Utah State', 'Army']) {
            expect(team(name).turnovers_off_rank_released).toBe(7);
            expect(formatRank(team(name).turnovers_off_rank, ties)).toBe('T-6');
        }
    });

    test('the same rows as released (average method) print exactly what their min ranks do: the reprocess changes no label', () => {
        for (const m of ['turnovers_off', 'explosive_off']) {
            const released = tiedRanks(cfb.map((r) => r[`${m}_rank_released`]), 'cfb')!;
            const min = tiedRanks(cfb.map((r) => r[`${m}_rank`]), 'cfb')!;
            expect(released.size).toBe(min.size);
            for (const r of cfb) expect(formatRank(r[`${m}_rank_released`], released), `${r.pos_team} ${m}`).toBe(formatRank(r[`${m}_rank`], min));
        }
        // 116 tied cells: 70 at x.5 (even-sized ties) and 46 in odd-sized ties (3 to 9 teams) averaged to a whole rank
        const tiedGroups = [...counts(cfb, 'turnovers_off_rank').values()].filter((k) => k > 1);
        expect(cfb.filter((r) => r.turnovers_off_rank_released % 1 === 0.5)).toHaveLength(70);
        expect(tiedGroups.reduce((x, y) => x + y, 0)).toBe(116);
        // Penn State / Utah State / Army: places 6-8 averaged to 7, which alone prints a plain "7"
        const ties = tiedRanks(cfb.map((r) => r.turnovers_off_rank_released), 'cfb');
        expect(formatRank(team('Penn State').turnovers_off_rank_released)).toBe('7');
        expect(formatRank(team('Penn State').turnovers_off_rank_released, ties)).toBe('T-6');
    });

    test('basketball (the 2024-25 college coach tables, averaged): every shared rank reads T-<best place>, every other as before', () => {
        for (const lg of ['mbb', 'wbb'] as const) {
            const rows = (college[lg].seasons as Row[]).filter((r) => typeof r.win_pct_rank === 'number');
            const ties = tiedRanks(rows.map((r) => r.win_pct_rank), lg);
            const n = counts(rows, 'win_pct_rank');
            expect([...n].some(([v, k]) => k > 2 && v % 1 === 0)).toBe(true);
            for (const r of rows) {
                const ahead = rows.filter((x) => x.win_pct_rank < r.win_pct_rank).length;
                expect(formatRank(r.win_pct_rank, ties)).toBe(n.get(r.win_pct_rank)! > 1 ? `T-${ahead + 1}` : String(r.win_pct_rank));
            }
        }
    });
});

describe('tiedRanks / rankTies', () => {
    test('skips missing and non-numeric entries, keeps numeric strings', () => {
        expect([...tiedRanks([1, null, undefined, 'NA', '', 1, '3', 3, 5], 'cfb')!]).toEqual([[1, 1], [3, 3]]);
        expect(tiedRanks([null, null, 'NA', 'NA'], 'cfb')!.size).toBe(0);
    });
    test('both conventions print the best place; what the column cannot prove stays unmarked', () => {
        expect([...tiedRanks([1, 3, 3, 3, 5.5, 5.5], 'mbb')!]).toEqual([[3, 2], [5.5, 5]]); // averaged
        expect([...tiedRanks([1, 3.5, 3.5, 3.5, 3.5], 'mbb')!]).toEqual([[3.5, 2]]); // places 2-5: not 3.5's floor
        expect(tiedRanks([1, 3, 3, 3, 5], 'cfb')!.size).toBe(0); // averaged, its only tie odd-sized: no x.5 to tell it by
        expect(tiedRanks([1, 4, 4], 'cfb')!.size).toBe(0); // the pool misses whoever is 2 and 3
        expect(tiedRanks([1, 2, 4, 4, 4], 'cfb')!.size).toBe(0); // min with 3rd missing: never "T-3"
        expect(tiedRanks([1, 2, 2, 3], 'cfb')!.size).toBe(0); // one row twice, not a tie: a min rank would go on at 4
        expect([...tiedRanks([1, 2, 2], 'cfb')!]).toEqual([[2, 2]]); // capped inside or right after the tie: still proven
        expect(tiedRanks([1, 2, 2, 4], 'nfl')).toBeUndefined(); // not the NFL
    });
    test('never a wrong marker: every conference and every cap of the CFB 2025 rows, min and averaged', () => {
        let marked = 0;
        for (const col of ['turnovers_off', 'explosive_off', 'success_off', 'net_adj_epa'].flatMap((m) => [`${m}_rank`, `${m}_rank_released`])) {
            const full = tiedRanks(cfb.map((r) => r[col]), 'cfb')!;
            const byRank = cfb.filter((r) => r[col] != null).toSorted((a, b) => a[col] - b[col]);
            const subsets = [...new Set(cfb.map((r) => r.conference))].map((c) => cfb.filter((r) => r.conference === c))
                .concat(byRank.map((_, i) => byRank.slice(0, i + 1)), byRank.map((_, i) => byRank.toSpliced(i, 1)));
            for (const s of subsets) for (const [v, place] of tiedRanks(s.map((r) => r[col]), 'cfb')!) {
                expect(full.get(v), `${col} ${v}`).toBe(place);
                marked++;
            }
        }
        expect(marked).toBeGreaterThan(0);
    });
    test("tiesOfRow: a separately cached row takes the pool's ties only where its value and rank are the pool's", () => {
        const ties = rankTies(cfb, ['explosive_off_rank', 'turnovers_off_rank'], 'cfb');
        const metrics = ['explosive_off', 'turnovers_off'];
        const rice = team('Rice');
        expect(tiesOfRow({ ...rice }, rice, metrics, ties)).toEqual(ties);
        // the row refreshed first: its rank moved onto a place the older pool has tied (Tulsa / Clemson's 87th)
        expect(Object.keys(tiesOfRow({ ...rice, explosive_off_rank: 87 }, rice, metrics, ties))).toEqual(['turnovers_off_rank']);
        // same rank, another value: two generations of the column
        expect(Object.keys(tiesOfRow({ ...rice, explosive_off: rice.explosive_off + 0.01 }, rice, metrics, ties))).toEqual(['turnovers_off_rank']);
        expect(tiesOfRow({ ...rice, season: 2024 }, rice, metrics, ties)).toEqual({});
        expect(tiesOfRow(rice, undefined, metrics, ties)).toEqual({});
        expect(tiesOfRow(undefined, rice, metrics, ties)).toEqual({});
    });
    test('one per column', () => {
        const t = rankTies(cfb, ['explosive_off_rank', 'net_adj_epa_rank'], 'cfb');
        expect([...t.explosive_off_rank!.keys()]).toEqual([71, 87]); // Rice / Illinois, Tulsa / Clemson
        expect(t.net_adj_epa_rank!.size).toBe(0);
    });
});

describe('callers', () => {
    test('nearby-rank lists (CFB team page): Rice and Illinois share 71st in Off Explosive Rate', () => {
        const lists = teamNeighborLists(cfb, team('Rice').team_id, 'cfb', 2025);
        const explosive = lists.find((l) => l.metric === 'explosive_off')!;
        const rank = (name: string) => explosive.rows.find((r) => r.label === name)?.rank;
        expect(rank('Rice')).toBe('T-71');
        expect(rank('Illinois')).toBe('T-71');
        expect(explosive.rows.filter((r) => r.rank === '70' || r.rank === '72').length).toBeGreaterThan(0);
        // net rating has no tie in 2025: no T- anywhere in its list
        expect(lists.find((l) => l.metric === 'net_adj_epa')!.rows.every((r) => !r.rank.startsWith('T-'))).toBe(true);
    });

    const rankCell = (html: string, name: string) => {
        const tr = html.split('<tr').find((t) => t.includes(`>${name}<`) && /<td class="text-right(?: text-nowrap)?" colspan="1">/.test(t));
        return tr?.match(/<td class="text-right(?: text-nowrap)?" colspan="1">([^<]*)<\/td>/)?.[1];
    };
    test('Five Factors (CFB team page): the summary row prints the tie its nearby-rank list does; without ties, the plain min rank', async () => {
        const { default: FiveFactors } = await import('../src/components/team/FiveFactorsTable.astro');
        const rice = team('Rice');
        const ties = tiesOfRow(rice, rice, ['explosive_off'], rankTies(cfb, ['explosive_off_rank'], 'cfb'));
        const render = (t?: typeof ties) => container.renderToString(FiveFactors, { props: { summary: rice as any, rankTies: t }, locals: locals('cfb') });
        expect(await render(ties)).toContain('#T-71<');
        expect(await render()).toContain('#71<');
        // averaged and with no column in hand: never the floor of an x.5 (Rice's released 71.5)
        expect(await container.renderToString(FiveFactors, { props: { summary: { ...rice, explosive_off_rank: 71.5 } as any }, locals: locals('cfb') })).not.toContain('T-');
    }, 60_000);

    test('team season board (turnover-luck, Giveaways/G): the min ranks read T- over the whole pool, a filtered board too', async () => {
        const { default: Table } = await import('../src/components/leaderboards/TeamLeaderboardTable.astro');
        const render = (conference?: string) => container.renderToString(Table, {
            props: { season: 2025, category: 'turnover-luck', metric: 'turnovers_off', rows: cfb, ...(conference ? { filter: { conference: { name: conference } }, filterName: conference } : {}) },
            request: new Request('https://gameonpaper.com/year/2025/teams/turnover-luck'),
            locals: { ...locals('cfb'), preview: true },
        });
        const html = await render();
        expect(rankCell(html, 'Memphis')).toBe('T-12');
        expect(rankCell(html, 'UTSA')).toBe('T-12');
        expect(rankCell(html, 'Penn State')).toBe('T-6');
        const lone = cfb.find((r) => counts(cfb, 'turnovers_off_rank').get(r.turnovers_off_rank) === 1)!;
        expect(rankCell(html, lone.pos_team)).toBe(String(lone.turnovers_off_rank));
        // the Big Ten board: Penn State's partners (Utah State, Army) are filtered out, the tie stays
        const b1g = await render('Big Ten');
        expect(rankCell(b1g, 'Penn State')).toBe('T-6');
        expect(b1g).not.toContain('>Army<');
    }, 60_000);

    // the NFL's ranks average their ties (real 2025 rows): the shared tables print them exactly as before
    test('NFL boards: no column gives ties, so a rank reads as it always has', async () => {
        const v2 = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/leaderboards-v2-2025.json.gz', import.meta.url))).toString());
        const passers: Row[] = v2.nfl.passing_qualified;
        for (const rows of [v2.nfl.team_summaries as Row[], passers]) {
            for (const col of Object.keys(rows[0]).filter((c) => c.endsWith('_rank'))) expect(tiedRanks(rows.map((r) => r[col]), 'nfl'), col).toBeUndefined();
        }
        // sacks hold an odd tie averaged to a whole rank: on the board it stays the plain rank, and an x.5 keeps its T-
        const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
        const html = await container.renderToString(Table, {
            props: { season: 2025, category: 'passing', metric: 'sacked', rows: passers },
            request: new Request('https://gameonpaper.com/nfl/year/2025/players/passing'),
            locals: { ...locals('nfl'), preview: true },
        });
        // the exact cell: no marker on the odd tie and no class the NFL's did not have
        const n = counts(passers, 'sacked_rank');
        for (const r of passers) expect(html).toContain(`<td class="text-right" colspan="1">${formatRank(r.sacked_rank)}</td>`);
        const odd = [...n.entries()].find(([v, k]) => k > 1 && v % 1 === 0)![0];
        const half = [...n.keys()].find((v) => v % 1 === 0.5)!;
        expect(html).toContain(`T-${Math.floor(half)}<`);
        expect(html).not.toContain(`T-${odd}<`);
        expect((html.match(/T-\d+</g) ?? []).length).toBe(passers.filter((r) => r.sacked_rank % 1 === 0.5).length);
    }, 60_000);

    // the same averaged rows on a college board (no college player capture holds a whole column): wiring, not data
    test('player board and player nearby ranks off the NFL: best places from the rows read, or from tiePool under a filter', async () => {
        const v2 = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/leaderboards-v2-2025.json.gz', import.meta.url))).toString());
        const passers: Row[] = v2.nfl.passing_qualified;
        const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
        const cells = async (props: object) => [...(await container.renderToString(Table, {
            props: { season: 2025, category: 'passing', metric: 'sacked', rows: passers, ...props },
            request: new Request('https://gameonpaper.com/year/2025/players/passing'),
            locals: { ...locals('cfb'), preview: true },
        })).matchAll(/<td class="text-right(?: text-nowrap)?" colspan="1">([^<]*)<\/td>/g)].map((m) => m[1]).sort();
        const best = (r: Row) => {
            const ahead = passers.filter((x) => x.sacked_rank < r.sacked_rank).length;
            return passers.filter((x) => x.sacked_rank === r.sacked_rank).length > 1 ? `T-${ahead + 1}` : String(r.sacked_rank);
        };
        expect(await cells({})).toEqual(passers.map(best).sort());
        const some = passers.filter((_, i) => i % 3 === 0);
        expect(await cells({ rows: some, tiePool: passers })).toEqual(some.map(best).sort());
        const { playerNeighborLists } = await import('../src/utils/neighbors');
        const tied: Row[] = passers.map((r) => ({ ...r, EPAplay_rank: r.sacked_rank, EPAplay: -r.sacked_rank }));
        const row = tied.find((r) => counts(passers, 'sacked_rank').get(r.sacked_rank)! > 2)!;
        const rank = (lg: 'cfb' | 'nfl') => playerNeighborLists(tied, `${row.player_id}:${row.team_id}`, 'passing', { ...locals(lg) }, 2025)
            .find((l) => l.metric === 'EPAplay')!.rows.find((r) => r.self)!.rank;
        expect(rank('cfb')).toBe(best(row));
        expect(rank('nfl')).toBe(formatRank(row.sacked_rank));
    }, 60_000);

    test('college coach board (mbb 2024-25 by Win%): as served (averaged) and on min ranks, every tie reads T-<best place>', async () => {
        const { default: BasketballCoachesRoute } = await import('../src/components/routes/BasketballCoachesRoute.astro');
        const render = async (rows: CoachRow[]) => {
            const html = await container.renderToString(BasketballCoachesRoute, {
                props: { data: { league: 'mbb', seasons: [2026, 2025], season: 2025, board: 'ratings', sort: 'win_pct', rows } as any },
                locals: { league: 'mbb', preview: true } as App.Locals,
            });
            return html.slice(html.indexOf('<tbody'));
        };
        const served = college.mbb.seasons as Row[];
        const n = counts(served, 'win_pct_rank');
        // a two-way tie (x.5, best place its floor) and a three-way one averaged to its middle place
        const half = served.find((r) => typeof r.win_pct_rank === 'number' && r.win_pct_rank % 1 === 0.5 && n.get(r.win_pct_rank) === 2)!;
        const odd = [...n.entries()].find(([v, k]) => k === 3 && v % 1 === 0)![0];
        const cells = (html: string, text: string) => (html.match(new RegExp(`class="text-right(?: text-nowrap)?">${text}</td>`, 'g')) ?? []).length;
        const asServed = await render(served as CoachRow[]);
        expect(cells(asServed, `T-${Math.floor(half.win_pct_rank)}`)).toBe(2);
        // the odd tie: its best place, never the plain or marked middle one it is averaged to
        expect(cells(asServed, `T-${odd - 1}`)).toBe(3);
        expect(cells(asServed, String(odd))).toBe(0);
        expect(cells(asServed, `T-${odd}`)).toBe(0);
        // the same coaches ranked by min (1 + how many rank ahead): the two ties above read T- at their best place
        const ranked = served.map((r) => r.win_pct_rank).filter((v): v is number => typeof v === 'number');
        const min = served.map((r) => ({ ...r, win_pct_rank: typeof r.win_pct_rank === 'number' ? 1 + ranked.filter((x) => x < r.win_pct_rank).length : r.win_pct_rank }));
        const onMin = await render(min as CoachRow[]);
        expect(cells(onMin, `T-${odd - 1}`)).toBe(3);
        expect(cells(onMin, `T-${Math.floor(half.win_pct_rank)}`)).toBe(2);
    }, 60_000);
});
