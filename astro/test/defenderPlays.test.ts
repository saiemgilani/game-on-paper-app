import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { teamLabels, withDefenderCredits, withoutTeamPrefix } from '../src/utils/defenderPlays';

// ACC-2026-0276, 'defender-play-credits': forced fumbles and recoveries on the game page's Defense lines, and the Defense
// section of a game ESPN gives no defensive box, on real processed games (fixtures/README.md).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const game = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const CAR_TB = game('game-401873094-nfl');
const JAX_CLE = game('usage-nfl-401872922');
const BAL_KC = game('game-401671789-nfl');
const OKST_CMU = game('usage-cfb-400869270'); // 2016: no ESPN defensive box, no tacklers in the text
const NDSU_ACU = game('game-401729745'); // 2024 FCS: the same, and its rows have no pass_breakups or forced_fumbles column

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });
const render = async (g: any, teamId: number, league: 'cfb' | 'nfl', on: boolean, spans = false) => {
    const { default: Section } = await import('../src/components/game/metrics/TeamPlayerStats.astro');
    return container.renderToString(Section, {
        props: { box: g.advBoxScore, plays: g.plays, teamId, season: 2025, league, spans: spans ? g.advBoxScoreSpans : undefined },
        locals: { league, flagOverrides: { 'defender-play-credits': on } } as any,
    });
};
/** The Defense section's [name, line] pairs, tags dropped. */
const defense = (html: string): [string, string][] => {
    const at = html.search(/>Defense<\/td>/);
    if (at < 0) return [];
    const rest = html.slice(at + 12);
    const end = rest.search(/gt_group_heading|<\/table>/);
    const text = (s: string) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const cells = [...rest.slice(0, end).matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
    const out: [string, string][] = [];
    for (let i = 0; i + 1 < cells.length; i += 2) out.push([text(cells[i].slice(0, cells[i].indexOf('</td>'))), text(cells[i + 1])]);
    return out;
};
const lineOf = (html: string, name: string) => defense(html).find(([n]) => n === name)?.[1];

describe('a game with an ESPN defensive box', () => {
    test('NFL 401873094: each forced fumble and recovery lands on its own defender', async () => {
        const tb = await render(CAR_TB, 27, 'nfl', true), car = await render(CAR_TB, 29, 'nfl', true);
        expect(lineOf(tb, 'Jacob Parrish')).toMatch(/^\d+ tackles? .*, 1 FF$/);
        expect(lineOf(tb, 'Kevin Knowles')).toMatch(/1 FR$/);
        expect(lineOf(car, 'Will Lee III')).toMatch(/^\d+ tackles? .*, 1 FF$/);
        expect(lineOf(car, 'Zakee Wheatley')).toMatch(/1 INT.*, 1 FF$/);
        expect(defense(car).filter(([, l]) => / F[FR]/.test(l))).toHaveLength(2);
    });

    test('one player with both (Josh Hines-Allen, 401872922)', async () => {
        expect(lineOf(await render(JAX_CLE, 30, 'nfl', true), 'Josh Hines-Allen')).toMatch(/, 1 FF, 1 FR$/);
    });

    test("every recovery shown is ESPN's own fumbles table's, and none is dropped", async () => {
        let checked = 0;
        for (const [g, league] of [[CAR_TB, 'nfl'], [JAX_CLE, 'nfl'], [BAL_KC, 'nfl'], [OKST_CMU, 'cfb'], [NDSU_ACU, 'cfb']] as const) {
            const espn = g.advBoxScore.espn_players.filter((e: any) => e.category === 'fumbles' && e.fumblesRecovered > 0);
            for (const teamId of new Set<number>(g.advBoxScore.defensive_players.map((d: any) => d.def_pos_team))) {
                const shown = defense(await render(g, teamId, league, true)).filter(([, l]) => / FR$/.test(l));
                const credited = g.advBoxScore.defensive_players.filter((d: any) => d.def_pos_team === teamId && d.fumble_recoveries > 0);
                expect(shown).toHaveLength(credited.length);
                for (const [name, line] of shown) {
                    const own = espn.filter((e: any) => e.team_id === teamId && e.athlete === name);
                    expect(own, name).toHaveLength(1);
                    expect(line, name).toMatch(new RegExp(`${own[0].fumblesRecovered} FR$`));
                    checked++;
                }
            }
        }
        expect(checked).toBe(5);
    });

    test('the flag adds only those: every line starts as it does without it', async () => {
        const on = defense(await render(CAR_TB, 27, 'nfl', true)), off = defense(await render(CAR_TB, 27, 'nfl', false));
        off.forEach(([name, line], i) => {
            expect(on[i][0]).toBe(name);
            expect(on[i][1].replace(/, \d F[FR]/g, '')).toBe(line);
        });
    });
});

describe('the quarter and half windows of a game with one', () => {
    test('NFL 401873094: a window ESPN has no box for lists its credited defenders, and no tackles', async () => {
        const windows = (html: string) => html.split('data-player-span=').slice(1);
        const off = windows(await render(CAR_TB, 27, 'nfl', false, true)), on = windows(await render(CAR_TB, 27, 'nfl', true, true));
        expect(on).toHaveLength(off.length);
        const gained = on.slice(1).filter((w, i) => defense(w).length > 0 && defense(off[i + 1]).length === 0);
        expect(gained).toHaveLength(5);
        for (const w of gained) {
            expect(defense(w).every(([, l]) => /^\d+ (sack|INT|PBU|FF|FR)/.test(l))).toBe(true);
            expect(w).toMatch(/title="Counted from the play-by-play\. [^"]*">Defense/);
        }
        expect(on[0]).toMatch(/title="Tackles, sacks, interceptions and passes broken up from ESPN[^"]*">Defense/);
    });
});

describe('the section heading', () => {
    test("says ESPN's box only where a line is from it", async () => {
        expect(await render(OKST_CMU, 197, 'cfb', true)).toMatch(/title="Counted from the play-by-play\. [^"]*">Defense/);
        // off: today's words
        expect(await render(CAR_TB, 27, 'nfl', false)).toContain('title="Read from the tacklers ESPN names in the play text. Older games carry no tacklers and show nothing here.">Defense');
    });
});

describe("a defender ESPN's box leaves out of a game it covers", () => {
    test('is marked play-by-play when his line has a sack or an interception', async () => {
        const g = structuredClone(CAR_TB);
        const team = 27;
        g.advBoxScore.defensive_players.push({ def_pos_team: team, player_name: 'Zeb Quill', sacks: 1 }, { def_pos_team: team, player_name: 'Yan Quarry', forced_fumbles: 1 });
        const html = await render(g, team, 'nfl', true);
        expect(lineOf(html, 'Zeb Quill')).toBe('1 sack (play-by-play)');
        expect(lineOf(html, 'Yan Quarry')).toBe('1 FF');
    });
});

describe('a game without one', () => {
    test('college 400869270 (2016): the play-by-play credits are the section, with no tackle count', async () => {
        expect(defense(await render(OKST_CMU, 197, 'cfb', false))).toEqual([]);
        const html = await render(OKST_CMU, 197, 'cfb', true);
        expect(defense(html)).toEqual([
            ['Ashton Lampkin', '1 FF'], ['DeQuinton Osborne', '1 sack'], ['Devante Averette', '1 FR'], ['Jarrell Owens', '1 sack'],
            ['Ramon Richards', '1 INT'], ['Tralund Webber', '1 sack'], ['Jordan Sterns', '3 PBU'], ['Motekiai Maile', '1 PBU'],
        ]);
        expect(html).toContain('data-flag="defender-play-credits"');
    });

    test('FCS 401729745 (2024): a payload missing whole columns draws, and prints none of them', async () => {
        const html = await render(NDSU_ACU, 2449, 'cfb', true);
        expect(lineOf(html, 'Logan Kopp')).toBe('1 INT, 1 FR');
        expect(lineOf(html, 'Eli Mostaert')).toBe('1 sack');
        expect(html).not.toMatch(/undefined|NaN/);
    });

    test("a quarter's box uses its own credits, under the full game's team name", async () => {
        const html = await render(OKST_CMU, 197, 'cfb', true, true);
        const windows = html.split('data-player-span=').slice(1).map((w) => [w.slice(1, w.indexOf('"', 1)), defense(w).length]);
        const rows = (k: string) => OKST_CMU.advBoxScoreSpans[k].defensive_players.filter((d: any) => d.def_pos_team === 197).length;
        for (const [k, n] of windows.slice(1)) expect(n, String(k)).toBe(rows(String(k)));
        expect(html).not.toContain('OKSt Devante');
    });
});

describe('joining by name', () => {
    test("the team before the name is dropped only when it is a name the game's text gives a team", () => {
        const labels = teamLabels(OKST_CMU.plays);
        // CMich is not ESPN's abbreviation (CMU)
        expect(labels.has('cmich') && labels.has('okst')).toBe(true);
        expect(withoutTeamPrefix('OKSt Devante Averette', labels)).toBe('Devante Averette');
        expect(withoutTeamPrefix('CMich Joe Ostman', labels)).toBe('Joe Ostman');
        expect(withoutTeamPrefix('JT Daniels Smith', labels)).toBe('JT Daniels Smith');
        expect(withoutTeamPrefix('OKSt Averette', labels)).toBe('OKSt Averette');
        expect(withoutTeamPrefix('Troy Pride Jr.', new Set(['troy']))).toBe('Troy Pride Jr.');
        expect(withoutTeamPrefix('OKSt Devante Averette')).toBe('OKSt Devante Averette');
    });

    const row = (player_name: string, more: Record<string, number> = { forced_fumbles: 1 }) => ({ def_pos_team: 1, player_name, ...more });
    const line = (name: string) => ({ name });
    const NONE: { name: string }[] = [];

    test.each([
        ['Josh Hines-Allen', 'J.Hines-Allen'], ['J.Hines-Allen', 'Josh Hines-Allen'], ['Jaylen Watson', 'Ja.Watson'], ['Ja.Watson', 'Jaylen Watson'],
        ['Marcus Crumby', 'CRUMBY'], ['John Henry Daley', 'J.Daley'], ['D.J. Jones', 'DJ Jones'], ['Kevin Byard III', 'K.Byard'],
        ['Kevin Byard III', 'Kevin Byard'], ['Amon-Ra St. Brown', 'A.St. Brown'], ['Ha Ha Clinton-Dix', 'H.Clinton-Dix'],
    ])('line %s takes the credit of %s', (l, r) => {
        expect(withDefenderCredits([line(l)], [row(r)], 1)).toEqual([{ name: l, FF: 1, FR: 0 }]);
    });

    test.each([['Jaylen Watson', 'Jo.Watson'], ['Jacob Parrish', 'Jalen Parrish'], ['D.J. Jones', 'Chris Jones'], ['Marcus Crumby', 'CRUM'], ['Ja.Watson', 'Jo.Watson'], ['Marcus Jones Jr.', 'Marcus Jones III']])('line %s is not %s', (l, r) => {
        expect(withDefenderCredits([line(l)], [row(r)], 1).map((d) => d.name)).toEqual([l, r]);
    });

    test('a shortened name cannot override a conflicting suffix in the box', () => {
        const will = CAR_TB.advBoxScore.defensive_players.find((r: any) => r.player_name === 'Will Lee III');
        const out = withDefenderCredits([line('W.Lee Jr.')], [will], 29);
        expect(out[0]).toEqual(line('W.Lee Jr.'));
        expect(out[1]).toMatchObject({ name: 'Will Lee III', FF: 1 });
    });
    test('the complete defense controls whether an abbreviated recovery can be merged', () => {
        const jacob = CAR_TB.advBoxScore.defensive_players.find((r: any) => r.player_name === 'Jacob Parrish');
        const short = { ...jacob, player_name: 'J.Parrish', forced_fumbles: 0, fumble_recoveries: 1 };
        const out = withDefenderCredits([line('Jacob Parrish'), line('Jalen Parrish')], [jacob, short], 27);
        expect(out[0]).toMatchObject({ FF: 1, FR: 0 });
        expect(out[1]).toEqual(line('Jalen Parrish'));
        expect(out[2]).toMatchObject({ name: 'J.Parrish', FR: 1, playsOnly: true });
    });
    test('empty lines and unnamed credits do not steal a real recovery', () => {
        const josh = JAX_CLE.advBoxScore.defensive_players.find((r: any) => r.player_name === 'Josh Hines-Allen');
        const empty = { ...josh, player_name: 'James Hines-Allen', forced_fumbles: 0, fumble_recoveries: 0, sacks: 0 };
        expect(withDefenderCredits([line('J.Hines-Allen')], [empty, josh, { ...josh, player_name: '  ' }], 30))
            .toEqual([{ name: 'J.Hines-Allen', FF: 1, FR: 1 }]);
        expect(withDefenderCredits(NONE, [{ ...josh, forced_fumbles: -1, fumble_recoveries: 0.5 }], 30)[0])
            .toMatchObject({ SACK: 1.5, FF: 0, FR: 0 });
    });
    test('one player the rows name two ways is one line, with both counts', () => {
        const rows = [row('OKSt Devante Averette', { fumble_recoveries: 1 }), row('D.Averette', { sacks: 1 }), row('Devante Averette', { sacks: 1 })];
        const out = withDefenderCredits(NONE, rows, 1, new Set(['okst']));
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ name: 'Devante Averette', SACK: 2, FR: 1 });
    });

    test('two men one short line could be: neither gets it, and no sack or interception is said twice', () => {
        const rows = [row('Jacob Smith'), row('Jalen Smith', { forced_fumbles: 1, interceptions: 1 })];
        const out = withDefenderCredits([line('J.Smith')], rows, 1);
        expect(out.map((d) => [d.name, d.FF])).toEqual([['J.Smith', undefined], ['Jacob Smith', 1], ['Jalen Smith', 1]]);
        expect(out[2]).toMatchObject({ INT: 0, playsOnly: true });
        // the rows alone: J.Smith could be either, so three lines, whatever order they come in
        const three = ['J.Smith', 'Ja.Smith', 'Jo.Smith'].map((n) => row(n, { sacks: 1 }));
        for (const r of [three, [...three].reverse()]) {
            expect(withDefenderCredits(NONE, r, 1).map((d) => [d.name, (d as any).SACK])).toEqual([['J.Smith', 1], ['Ja.Smith', 1], ['Jo.Smith', 1]]);
        }
        // a short row before the full one still folds into it
        expect(withDefenderCredits(NONE, [row('J.Smith'), row('Jacob Smith')], 1).map((d) => [d.name, d.FF])).toEqual([['Jacob Smith', 2]]);
    });

    test('a suffix tells two men apart when both are there', () => {
        const rows = [row('Michael Carter', { fumble_recoveries: 1 }), row('Michael Carter II', { interceptions: 1, forced_fumbles: 1 })];
        expect(withDefenderCredits(NONE, rows, 1).map((d) => d.name).sort()).toEqual(['Michael Carter', 'Michael Carter II']);
        const out = withDefenderCredits([line('Michael Carter II')], rows, 1);
        expect(out[0]).toEqual({ name: 'Michael Carter II', FF: 1, FR: 0 });
        expect(out[1]).toMatchObject({ name: 'Michael Carter', FR: 1, playsOnly: true });
        const both = withDefenderCredits([line('Marcus Jones Jr.'), line('Marcus Jones')], [row('Marcus Jones')], 1);
        expect(both).toEqual([{ name: 'Marcus Jones Jr.' }, { name: 'Marcus Jones', FF: 1, FR: 0 }]);
    });

    test('a defender no line holds keeps all his credits', () => {
        expect(withDefenderCredits([line('Jacob Parrish')], [row('Al Smith', { sacks: 1, interceptions: 1, forced_fumbles: 1 })], 1)[1])
            .toMatchObject({ name: 'Al Smith', SACK: 1, INT: 1, FF: 1, playsOnly: true });
    });

    test('a short name two lines could hold is joined to neither', () => {
        const two = withDefenderCredits([line('Jacob Parrish'), line('Jalen Parrish')], [row('J.Parrish', { forced_fumbles: 1, sacks: 1 })], 1);
        expect(two.slice(0, 2)).toEqual([{ name: 'Jacob Parrish' }, { name: 'Jalen Parrish' }]);
        expect(two[2]).toMatchObject({ name: 'J.Parrish', SACK: 0, FF: 1, playsOnly: true });
    });

    test("another team's rows and an absent box change nothing", () => {
        const lines = [{ name: 'A B' }];
        expect(withDefenderCredits(lines, [{ def_pos_team: 2, player_name: 'A B', forced_fumbles: 1 }], 1)).toEqual(lines);
        expect(withDefenderCredits(lines, undefined, 1)).toEqual(lines);
    });
});
