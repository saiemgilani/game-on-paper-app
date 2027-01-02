// ACC-2026-0717: pick a stretch of a final on its lead chart ('bball-game-stretch'), on the five real finals of minutesBox.test.ts (the committed
// Data API captures and the public releases' stints; fixtures/README.md, minutes-box-stints).
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

import NbaGamePage from '../src/components/nba/game/NbaGamePage.astro';
import { fromDataApi, type NbaGame } from '../src/resources/nbaGame';
import type { MappedStint, ShiftReads } from '../src/resources/gameStints';
import { packMinutes } from '../src/utils/minutesBox';
import { packStretch } from '../src/utils/gameStretchPack';
import { stretchLine, stretchTotals, stretchUnits, totalCells, unitCells } from '../src/utils/gameStretch';
import { courtFor } from '../src/basketball/config';
import { FLAGS } from '../src/utils/features';
import { bballOnly } from './helpers/flags';
import { withoutRoot } from './helpers/astroRoot';

type Pro = 'nba' | 'wnba';
const STINTS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/minutes-box-stints.json.gz', import.meta.url))).toString()) as Record<string, { stints: [string, 'home' | 'away', number, number, number][]; second?: Record<string, number> }>;
const FINALS: [Pro, string][] = [['nba', '401766458'], ['nba', '401909281'], ['wnba', '401736325'], ['wnba', '401736289'], ['wnba', '401736287']];
const load = (league: Pro, id: string): NbaGame => {
    const g = fromDataApi(JSON.parse(readFileSync(new URL(`./fixtures/${league}/game_${id}_api.json`, import.meta.url)).toString()), league);
    return { ...g, plays: g.plays.map((p) => ({ ...p, athleteId2: p.athleteId2 ?? STINTS[g.id].second?.[p.id] ?? null })) };
};
const reads = (id: string): ShiftReads => ({ stints: STINTS[id].stints.map(([espn, side, period, clock_in, clock_out]) => ({ espn, side, period, clock_in, clock_out }) as MappedStint), minutes: {} });
const packs = (league: Pro, id: string) => {
    const game = load(league, id), court = courtFor(league, game.season), minutes = league === 'nba' ? 12 : 10;
    const pack = packMinutes(game, reads(id), court, minutes, league)!;
    return { game, pack, stretch: packStretch(game, pack, court, minutes)!, last: pack.minutes.length - 1, court, minutes };
};

describe('a stretch of the game', () => {
    for (const [league, id] of FINALS) test(`${league} ${id}: the whole game is the final score, the team box and each player's plus-minus`, () => {
        const { game, pack, stretch, last } = packs(league, id);
        const totals = stretchTotals(pack, 0, last), units = stretchUnits(pack, stretch.scores, 0, last);
        for (const side of ['away', 'home'] as const) {
            const sum = (k: 'fg' | 'fg3' | 'ft', i: number) => game[side].players.reduce((t, p) => t + (p.did_not_play ? 0 : Number(p[k].split('-')[i]) || 0), 0);
            expect(totals[side]).toEqual({ start: 0, pts: game[side].score, fgm: sum('fg', 0), fga: sum('fg', 1), fg3m: sum('fg3', 0), fg3a: sum('fg3', 1), ftm: sum('ft', 0), fta: sum('ft', 1) });
            expect(units.filter((u) => u.side === side).reduce((t, u) => t + u.seconds, 0)).toBeCloseTo(pack.minutes.length * 60, 6);
            expect(units.filter((u) => u.side === side).reduce((t, u) => t + u.pts, 0)).toBe(game[side].score);
        }
        // five finals, 93 players: 87 are the official plus-minus, the other six (all in 401766458) 1 or 2 off it
        let off = 0;
        for (const p of [...game.home.players, ...game.away.players]) {
            if (p.did_not_play || !p.minutes) continue;
            const i = pack.players.findIndex((x) => x.id === String(p.athlete_id));
            const ours = units.filter((u) => u.players.includes(i)).reduce((t, u) => t + u.pts - u.against, 0);
            expect(Math.abs(ours - Number(p.plus_minus)), p.name).toBeLessThanOrEqual(2);
            if (ours !== Number(p.plus_minus)) off++;
        }
        expect(off).toBe(id === '401766458' ? 6 : 0);
        // one heave in the five games was shot from past the drawn court
        expect(totals.away.fga + totals.home.fga - stretch.shots.length).toBe(id === '401736289' ? 1 : 0);
        expect(stretch.shots.filter((s) => s.made)).toHaveLength(totals.away.fgm + totals.home.fgm);
    });
    test('any cut of the game adds up: score before, points, lineups and player lines', () => {
        const { pack, stretch, last } = packs('wnba', '401736289');
        for (const cut of [0, 9, 23, last - 1]) {
            const a = stretchTotals(pack, 0, cut), b = stretchTotals(pack, cut + 1, last);
            for (const s of ['away', 'home'] as const) {
                expect(b[s].start).toBe(a[s].pts);
                const points = (from: number, to: number) => stretchUnits(pack, stretch.scores, from, to).filter((u) => u.side === s).reduce((t, u) => t + u.pts, 0);
                expect([points(0, cut), points(cut + 1, last)]).toEqual([a[s].pts, b[s].pts]);
            }
            expect(stretch.shots.filter((x) => x.minute <= cut && x.made)).toHaveLength(a.away.fgm + a.home.fgm);
        }
    });
    test('a free throw before the tip counts for the starters', () => {
        const { pack, stretch, last } = packs('wnba', '401736289');
        const early = stretch.scores.map((s, i) => (i ? s : [0, 0, s[2], s[3]] as typeof s));
        const points = (scores: typeof stretch.scores) => stretchUnits(pack, scores, 0, last).reduce((t, u) => t + u.pts, 0);
        expect(points(early)).toBe(points(stretch.scores));
    });
    test('a game whose scores do not come to the final score has no stretch', () => {
        const { game, pack, court, minutes } = packs('nba', '401909281');
        expect(packStretch({ ...game, home: { ...game.home, score: game.home.score! + 1 } }, pack, court, minutes)).toBeNull();
    });
    test('the words', () => {
        expect(stretchLine('Q4 5:00', 'Q4 0:00', false, ['ORL', 18], ['TOR', 12])).toBe('Q4 5:00 to Q4 0:00: ORL 18, TOR 12');
        expect(stretchLine('Q1 12:00', 'Q4 0:00', true, ['ORL', 121], ['TOR', 114])).toBe('The whole game: ORL 121, TOR 114');
        const { pack } = packs('nba', '401909281');
        expect(unitCells(pack, { side: 'away', players: [0, 1, 2, 3, 4], seconds: 125, pts: 4, against: 9 }).slice(1)).toEqual(['2:05', '4-9', '−5']);
        expect(unitCells(pack, { side: 'away', players: [0], seconds: 60, pts: 4, against: 2 }).slice(1)).toEqual(['1:00', '4-2', '+2']);
    });
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const page = async (g: NbaGame, on: boolean, off: Record<string, boolean> = {}) => withoutRoot(await container.renderToString(NbaGamePage, {
    props: { game: g, shift: reads(g.id) }, request: new Request(`https://gameonpaper.com/nba/game/${g.id}`),
    locals: { league: 'nba', preview: true, flagOverrides: { ...bballOnly('bball-game-stretch', 'bball-minutes-box', 'bball-shift-chart'), ...(on ? {} : { 'bball-game-stretch': false }), ...off } } as App.Locals,
}));
const panel = (html: string) => html.split('id="minutes"')[1].split('id="shifts"')[0];

describe('the panel', () => {
    test("'bball-game-stretch' is a preview flag", () => { expect(FLAGS['bball-game-stretch']).toBe('preview'); });
    test('it opens on the last five minutes: score, shots and lineups of those alone', async () => {
        const { game, pack, stretch, last } = packs('nba', '401909281');
        const body = panel(await page(game, true)), totals = stretchTotals(pack, 43, last);
        expect(body).toContain('data-flag="bball-game-stretch"');
        expect(body).toContain(`Q4 5:00 to Q4 0:00: ORL ${totals.away.pts}, TOR ${totals.home.pts}`);
        for (const s of ['away', 'home'] as const) {
            const row = body.split(`data-stretch-total="${s}"`)[1].split('</tr>')[0];
            expect([...row.matchAll(/<td[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(totalCells(totals[s]));
        }
        const marks = [...body.matchAll(/data-minute="(\d+)"( display="none")?/g)];
        expect(marks).toHaveLength(stretch.shots.length);
        for (const [, minute, hidden] of marks) expect(Boolean(hidden)).toBe(Number(minute) < 43);
        for (const u of stretchUnits(pack, stretch.scores, 43, last).filter((x) => x.side === 'home').slice(0, 5)) expect(body).toContain(unitCells(pack, u)[0]);
        expect(body).not.toMatch(/NaN|undefined/);
        expect(body).toContain('id="minutes-from"');
    });
    test('with the flag off the panel is the minutes box alone; without the minutes box there is none', async () => {
        const g = load('nba', '401909281'), off = panel(await page(g, false));
        expect(off).toContain('data-flag="bball-minutes-box"');
        expect(off).not.toContain('stretch');
        expect(await page(g, true, { 'bball-minutes-box': false })).not.toContain('id="minutes"');
    });
});
