// Roster moves ('bball-roster-moves', ACC-2026-0525) on three real teams (fixtures/README.md: roster-moves.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { expect, test } from 'vitest';
import Section from '../src/components/nba/RosterMoves.astro';
import { ROSTER_MOVE_COLUMNS, rosterMoves, type RosterMoveRow } from '../src/utils/rosterMoves';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/roster-moves.json.gz', import.meta.url))).toString()) as Record<'duke2026' | 'duke2024' | 'uconn2027' | 'nameless2027', RosterMoveRow[]>;
const render = async (data: unknown, season: number, league: 'mbb' | 'wbb' = 'mbb', pages: number[] = []) => (await AstroContainer.create()).renderToString(Section, { locals: { league, preview: true } as any,
    props: { data, season, q: `?season=${season}`, pages } as any });

test("everyone is in one group, and the returning minutes are sdv-db's own share", () => {
    expect(Object.keys(F.duke2026[0]).join()).toBe(ROSTER_MOVE_COLUMNS);
    for (const rows of Object.values(F)) {
        const m = rosterMoves(rows)!, players = m.groups.flatMap((g) => g.players);
        expect(players.map((p) => p.id).sort()).toEqual(rows.map((r) => r.athlete_id).sort());
        for (const g of m.groups) expect(g.players.length).toBe(m.counts[g.key]);
        expect(m.groups.every((g) => g.players.length > 0)).toBe(true);
    }
    const duke = rosterMoves(F.duke2026)!;
    expect(duke.counts).toEqual({ back: 6, in: 2, new: 6, out: 1, gone: 8 });
    expect(duke.backMinutes).toBeCloseTo(24.4809, 3); // preseason_outlook.back_min_pct for Duke's 2025-26: the 200 minutes Jack Scott played at Princeton are not Duke's
});
test('averages, the other college, and most minutes first', () => {
    const { groups } = rosterMoves(F.duke2026)!, group = (k: string) => groups.find((g) => g.key === k)!.players;
    expect(group('new')[0]).toMatchObject({ name: 'Cameron Boozer', detail: 'F, Freshman', other: null, before: null, now: { gp: 38, pts: 855 / 38 } });
    expect(group('new').at(-1)!.now).toBeNull(); // on the roster, no game
    expect(group('gone')[0]).toMatchObject({ name: 'Kon Knueppel', before: { gp: 39 }, now: null });
    expect(group('in').map((p) => [p.name, p.other!.name, p.before === null])).toEqual([['Jack Scott', 'Princeton Tigers', false], ['Ifeanyi Ufochukwu', 'Rice Owls', true]]);
    expect(group('out')[0]).toMatchObject({ name: 'Stanley Borden', other: { name: 'UTSA Roadrunners' } });
});
test('no row is no section; nobody with minutes last season is no share', () => {
    expect(rosterMoves([])).toBeNull();
    expect(rosterMoves(F.duke2026.filter((r) => r.move === 'new'))!.backMinutes).toBeNull();
});
test('the section: the line, links that open, and the note on seasons without rosters', async () => {
    const html = await render(rosterMoves(F.duke2026), 2026, 'mbb', [5041935]);
    expect(html).toContain("Since 2024-25: 6 back, with 24% of last season&#39;s minutes; 2 from other colleges, 6 new, 1 to another college and 8 gone.");
    expect(html.match(/data-player="/g)).toHaveLength(23);
    expect(html).toContain('/mbb/players/5041935?season=2026');
    expect(html).not.toContain('/mbb/players/5041939'); // no page this season
    expect(html).toContain('from <a href="/mbb/team/163?season=2025"><span class="d-md-none">PRIN</span><span class="d-none d-md-inline">Princeton Tigers</span></a>');
    expect(html).not.toMatch(/>[^<]*(NaN|undefined|null|n\/a)/);
    expect(html).not.toContain('ESPN has no rosters');
    expect(await render(rosterMoves(F.duke2024), 2024)).toContain('ESPN has no rosters for 2022-23 or 2023-24, so a player who sat out one of them can count as new or gone.');
    expect(await render(rosterMoves(F.duke2024), 2025)).toContain('ESPN has no rosters for 2023-24, so a player who sat it out can count as new.'); // the men's files start a season before the women's
    expect(await render(rosterMoves(F.uconn2027), 2025, 'wbb')).toContain('ESPN has no rosters for 2023-24 or 2024-25');
    expect(await render(rosterMoves(F.nameless2027), 2027, 'wbb')).toContain('Name not listed');
    const uconn = await render(rosterMoves(F.uconn2027), 2027, 'wbb');
    expect(uconn).toContain('minutes; 3 new, 2 to other colleges and 3 gone.'); expect(uconn).not.toContain('data-move="in"');
    expect(await render(null, 2026)).toContain('temporarily unavailable');
});
