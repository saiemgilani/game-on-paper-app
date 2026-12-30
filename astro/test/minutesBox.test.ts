// ACC-2026-0227: the player box for the minutes the reader picks ('bball-minutes-box'), on five real finals: the games are
// the committed Data API captures, their stints the public releases' (fixtures/README.md, minutes-box-stints).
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
import { minuteClock, minutesCells, minutesLines, type MinutesPack } from '../src/utils/minutesLines';
import { courtFor } from '../src/basketball/config';
import { FLAGS } from '../src/utils/features';
import { bballOnly } from './helpers/flags';
import { withoutRoot } from './helpers/astroRoot';

type Pro = 'nba' | 'wnba';
const STINTS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/minutes-box-stints.json.gz', import.meta.url))).toString()) as Record<string, { stints: [string, 'home' | 'away', number, number, number][]; second?: Record<string, number> }>;
const FINALS: [Pro, string][] = [['nba', '401766458'], ['nba', '401909281'], ['wnba', '401736325'], ['wnba', '401736289'], ['wnba', '401736287']];
// the WNBA captures predate the read of a play's second athlete: it comes from the public release (`second`)
const withSecond = (g: NbaGame): NbaGame => ({ ...g, plays: g.plays.map((p) => ({ ...p, athleteId2: p.athleteId2 ?? STINTS[g.id].second?.[p.id] ?? null })) });
const load = (league: Pro, id: string): NbaGame => withSecond(fromDataApi(JSON.parse(readFileSync(new URL(`./fixtures/${league}/game_${id}_api.json`, import.meta.url)).toString()), league));
const reads = (id: string): ShiftReads => ({ stints: STINTS[id].stints.map(([espn, side, period, clock_in, clock_out]) => ({ espn, side, period, clock_in, clock_out }) as MappedStint), minutes: {} });
const pack = (league: Pro, id: string, g = load(league, id)) => packMinutes(g, reads(id), courtFor(league, g.season), league === 'nba' ? 12 : 10, league);
const sums = (p: MinutesPack, from: number, to: number) => new Map(minutesLines(p, from, to).map((l) => [p.players[l.player].id, l]));

describe('the count', () => {
    for (const [league, id] of FINALS) test(`${league} ${id}: the whole game is the official box, and its parts add up to it`, () => {
        const g = load(league, id), p = pack(league, id, g)!;
        const last = p.minutes.length - 1;
        const whole = sums(p, 0, last), parts = [sums(p, 0, 15), sums(p, 16, last)];
        let off = 0;
        for (const r of [...g.home.players, ...g.away.players]) {
            const l = whole.get(String(r.athlete_id));
            if (r.did_not_play || !r.minutes) { expect(l?.seconds ?? 0).toBe(0); continue; }
            expect([l!.pts, `${l!.fgm}-${l!.fga}`, `${l!.fg3m}-${l!.fg3a}`, `${l!.ftm}-${l!.fta}`]).toEqual([r.points, r.fg, r.fg3, r.ft]);
            for (const [a, b] of [[l!.reb, r.rebounds], [l!.ast, r.assists], [l!.stl, r.steals], [l!.blk, r.blocks], [l!.tov, r.turnovers]]) off += Math.abs(a! - b!);
            // the box rounds minutes to a whole one
            expect(Math.abs(l!.seconds! / 60 - r.minutes)).toBeLessThan(1.01);
            for (const k of ['pts', 'reb', 'ast', 'stl', 'blk', 'tov', 'pf', 'fga', 'fta', 'seconds'] as const)
                expect(parts.reduce((t, m) => t + (m.get(String(r.athlete_id))?.[k] ?? 0), 0)).toBe(l![k]);
        }
        expect(off).toBeLessThanOrEqual(2);
        // five a side, every minute
        for (const side of ['home', 'away']) for (const i of [0, 7, last]) {
            const secs = minutesLines(p, i, i).filter((l) => p.players[l.player].side === side).reduce((t, l) => t + (l.seconds ?? 0), 0);
            expect(secs).toBeCloseTo(300, 6);
        }
    });
    test('a game whose points do not come to the box, or whose other counts are far from it, is not shown', () => {
        const g = load('nba', '401766458');
        const without = (drop: (p: NbaGame['plays'][number]) => boolean) => pack('nba', '401766458', { ...g, plays: g.plays.filter((p) => !drop(p)) });
        const basket = g.plays.find((p) => p.scoringPlay)!;
        expect(without((p) => p === basket)).toBeNull();
        expect(without((p) => /rebound/i.test(p.typeText ?? ''))).toBeNull();
        const steal = g.plays.find((p) => /steal/i.test(p.text))!;
        expect(without((p) => p === steal)).not.toBeNull();
        expect(packMinutes(g, { stints: [], minutes: {} }, courtFor('nba', 2025), 12, 'nba')).toBeNull();
        expect(pack('nba', '401766458', { ...g, plays: g.plays.map((p) => (p === basket ? { ...p, clock: '' } : p)) })).toBeNull();
    });
    test('an older feed names the player who stole the ball first: the turnover still goes to the one who lost it', () => {
        const g = load('nba', '401766458');
        const old = { ...g, plays: g.plays.map((p) => (/turnover/i.test(p.typeText ?? '') && p.athleteId2 != null ? { ...p, athleteId: p.athleteId2, athleteId2: p.athleteId } : p)) };
        expect(old.plays).not.toEqual(g.plays);
        expect(pack('nba', '401766458', old)).toEqual(pack('nba', '401766458', g));
    });
    test('the cells', () => {
        const line = { player: 0, seconds: 330, pts: 9, reb: 1, ast: 2, stl: 0, blk: 0, tov: 1, pf: 3, fgm: 3, fga: 6, fg3m: 1, fg3a: 2, ftm: 2, fta: 2 };
        expect(minutesCells(line)).toEqual(['5.5', '9', '1', '2', '0', '0', '1', '3', '3-6', '1-2', '2-2', '65.4%']);
        expect(minutesCells({ ...line, seconds: null, pts: 0, fga: 0, fta: 0 })).toEqual(['–', '0', '1', '2', '0', '0', '1', '3', '3-0', '1-2', '2-0', '–']);
        expect([minuteClock(720), minuteClock(60), minuteClock(0)]).toEqual(['12:00', '1:00', '0:00']);
    });
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const page = async (league: Pro | 'mbb', g: NbaGame, on: boolean, shift: ShiftReads | null) => withoutRoot(await container.renderToString(NbaGamePage, {
    props: { game: g, shift }, request: new Request(`https://gameonpaper.com/${league}/game/${g.id}`),
    locals: { league, preview: true, flagOverrides: { ...bballOnly('bball-minutes-box', 'bball-shift-chart'), ...(on ? {} : { 'bball-minutes-box': false }) } } as App.Locals,
}));

describe('the panel', () => {
    test("'bball-minutes-box' is a preview flag", () => { expect(FLAGS['bball-minutes-box']).toBe('preview'); });
    test('it opens on the last quarter to the end of the game, players with no part in it hidden', async () => {
        const id = '401909281', g = load('nba', id), p = pack('nba', id, g)!;
        const html = await page('nba', g, true, reads(id));
        const body = html.split('id="minutes"')[1].split('id="shifts"')[0];
        expect(html).toContain('href="#minutes"');
        expect(body).toContain('data-flag="bball-minutes-box"');
        expect(body).toMatch(/<option value="43" selected[^>]*>Q4 5:00</);
        expect(body).toMatch(/<option value="47" selected[^>]*>Q4 0:00</);
        expect(body).not.toMatch(/NaN|undefined/);
        const lines = sums(p, 43, 47);
        p.players.forEach((player, i) => {
            const row = body.split(`data-player="${i}"`)[1].split('</tr>')[0];
            expect(/^[^>]*\bhidden/.test(row)).toBe(!lines.has(player.id));
            const l = lines.get(player.id);
            if (l) expect([...row.matchAll(/<td[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(minutesCells(l));
        });
        expect(JSON.parse(body.split('data-minutes-pack')[1].split('>').slice(1).join('>').split('</script')[0])).toEqual(JSON.parse(JSON.stringify(p)));
    });
    test('none with the flag off, with no stints or a failed read', async () => {
        const id = '401909281', g = load('nba', id);
        for (const html of [await page('nba', g, false, reads(id)), await page('nba', g, true, { stints: [], minutes: {} }), await page('nba', g, true, null)]) {
            expect(html).not.toContain('bball-minutes-box');
            expect(html).not.toContain('href="#minutes"');
        }
    });
});
