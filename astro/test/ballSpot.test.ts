// TFD-15 'ball-spot-strip': the spot read from real plays (JAX at CLE 2026, CMU at OKST 2016; fixtures/README.md),
// and the strip the header renders with the flag on.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { Settings } from 'luxon';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { loadGzJson } from './helpers/tables';
import { liveAt } from './helpers/liveGame';
import { ballSpot, latestSpotPlay, spotBreak } from '../src/utils/ballSpot';

const nfl = loadGzJson('usage-nfl-401872922.json.gz'); // home JAX 30, away CLE 5
const cfb = loadGzJson('usage-cfb-400869270.json.gz'); // home OKST 197, away CMU 2117
const NFL = { home: 30, away: 5 }, CFB = { home: 197, away: 2117 };
// the spot fields of every play of CAR at TB, 2026-11-30 (fixtures/README.md)
const mnf = JSON.parse(readFileSync(new URL('./fixtures/spot-plays-nfl-401873094.json', import.meta.url), 'utf8'));
const MNF = { home: String(mnf.competitors.find((c: any) => c.homeAway === 'home').team.id), away: String(mnf.competitors.find((c: any) => c.homeAway === 'away').team.id) };

describe('ballSpot', () => {
    test('home ball in the opponent half: x from the away goal, attacking left', () => {
        // "2nd & 6 at CLE 44", JAX ball
        expect(ballSpot(nfl.plays[10], NFL.home, NFL.away)).toEqual({ x: 44, offense: 'home', toGo: 44, redZone: false, downDistance: '2nd & 6 at CLE 44' });
    });
    test('away ball in its own half: attacking right', () => {
        // "2nd & 8 at CMU 15", CMU ball
        expect(ballSpot(cfb.plays[10], CFB.home, CFB.away)).toEqual({ x: 15, offense: 'away', toGo: 85, redZone: false, downDistance: '2nd & 8 at CMU 15' });
    });
    test('reads yardLine, not the 99 sentinel yardsToEndzone carries on some plays', () => {
        // "4th & 25 at CLE 46": yardsToEndzone 99, yardLine 54
        expect(nfl.plays[85].end.yardsToEndzone).toBe(99);
        expect(ballSpot(nfl.plays[85], NFL.home, NFL.away)).toMatchObject({ x: 46, offense: 'away', toGo: 54 });
    });
    test('inside the 20 is the red zone, at the 20 included', () => {
        // "2nd & Goal at CLE 4", JAX ball; and CMU at the OKST 14
        expect(ballSpot(nfl.plays[31], NFL.home, NFL.away)).toMatchObject({ x: 4, offense: 'home', toGo: 4, redZone: true });
        expect(ballSpot(cfb.plays[51], CFB.home, CFB.away)).toMatchObject({ x: 86, offense: 'away', toGo: 14, redZone: true });
        // the away ball's yardLine is its distance to the home goal it attacks
        const at = (toGo: number) => ballSpot({ end: { down: 1, yardLine: toGo, pos_team: { id: 5 } } }, 30, 5)?.redZone;
        expect([at(20), at(21)]).toEqual([true, false]);
        // and the home side's: yardLine is the home ball's distance from its own goal
        expect(ballSpot({ end: { down: 1, yardLine: 80, pos_team: { id: 30 } } }, 30, 5)).toMatchObject({ x: 20, toGo: 20, redZone: true });
    });
    test(`every play of three games: the spot is where ESPN's own "at <team> <n>" text puts it`, () => {
        for (const [game, ids, abbr] of [[nfl, NFL, { home: 'JAX', away: 'CLE' }], [cfb, CFB, { home: 'OKST', away: 'CMU' }], [mnf, MNF, { home: 'TB', away: 'CAR' }]] as const) {
            let checked = 0;
            for (const p of game.plays) {
                const spot = ballSpot(p, ids.home, ids.away);
                const m = /at (?:([A-Z]+) )?(\d+)$/.exec(p.end?.downDistanceText ?? '');
                if (!spot || !m) continue;
                const n = Number(m[2]);
                const expected = !m[1] ? 50 : m[1] === abbr.away ? n : m[1] === abbr.home ? 100 - n : NaN;
                expect(spot.x, `${p.id}: ${p.end.downDistanceText}`).toBe(expected);
                checked++;
            }
            expect(checked).toBeGreaterThan(130); // 139 JAX-CLE, 164 CMU-OKST, 165 CAR-TB: every scrimmage-down play with ESPN text
        }
    });
    test('a timeout is never the spot: an NFL "Official Timeout" can carry the home team whoever has the ball', () => {
        // CAR at TB, 2026-11-30 (fixtures/README.md): every timeout followed by a snap
        const P = mnf.plays as any[];
        let checked = 0, flipped = 0;
        P.forEach((p, i) => {
            if (!/timeout/i.test(p.type.text ?? '')) return;
            const next = P.slice(i + 1).find((q) => !/timeout/i.test(q.type.text ?? ''));
            if (!next || !(next.start.down >= 1)) return;
            const offense = String(next.start.pos_team.id) === MNF.home ? 'home' : 'away';
            const spot = ballSpot(latestSpotPlay(P.slice(0, i + 1)), MNF.home, MNF.away);
            if (spot) expect(spot.offense, `after play ${p.id}`).toBe(offense);
            const timeoutItself = ballSpot(p, MNF.home, MNF.away);
            if (timeoutItself && timeoutItself.offense !== offense) flipped++;
            checked++;
        });
        expect(checked).toBe(18);
        // reading the timeout itself would have flipped the strip twice in this game
        expect(flipped).toBe(2);
        expect(latestSpotPlay([])).toBeUndefined();
    });
    test('no scrimmage down, no spot: after a touchdown, pregame, a foreign team, no play', () => {
        expect(cfb.plays[178].end.down).toBe(-1); // the passing TD
        expect(ballSpot(cfb.plays[178], CFB.home, CFB.away)).toBeNull();
        expect(ballSpot(nfl.plays[10], 1, 2)).toBeNull();
        expect(ballSpot(nfl.plays[10], 30, 30)).toBeNull();
        expect(ballSpot(undefined, 30, 5)).toBeNull();
        expect(ballSpot({ end: { down: 1, yardLine: 0, pos_team: { id: 5 } } }, 30, 5)).toBeNull();
        expect(ballSpot({ end: { down: 1, yardLine: Number.NaN, pos_team: { id: 5 } } }, 30, 5)).toBeNull();
    });
});

let container: AstroContainer;
const zone = Settings.defaultZone;
beforeAll(async () => {
    // a final header carries its kickoff formatted on the server, in the process's zone: pinned, as the snapshots were
    Settings.defaultZone = 'America/New_York';
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
afterAll(() => { Settings.defaultZone = zone; });
// the checkout's absolute path (island component-urls), island uids and scoped-style ids vary by machine and render
const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');
async function header(league: 'cfb' | 'nfl', game: any, on: boolean) {
    const { default: GameHeader } = await import('../src/components/game/GameHeader.astro');
    return normalize(await container.renderToString(GameHeader, { props: { game }, locals: { league, flagOverrides: { 'ball-spot-strip': on } } as any }));
}
const strips = (html: string) => html.split('id="ball-spot"').length - 1;

describe('ball-spot-strip on', () => {
    test('[nfl] red zone: one strip, the ball where play 31 ends, red, facing the attacked goal', async () => {
        const html = await header('nfl', liveAt(nfl, 31), true);
        expect(strips(html)).toBe(1); // once, under both the desktop and phone headers
        expect(html).toContain('style="left:4%"');
        expect(html).toContain('ball-spot-ball ball-spot-rz');
        expect(html).toContain('>Red zone</span>');
        expect(html).toContain('bi-caret-left-fill');
        expect(html).toContain('aria-label="JAX ball, 2nd &amp; Goal at CLE 4, 4 yards from the CLE goal line, in the red zone"');
        expect(html).not.toContain('[object Object]');
    });
    test('[cfb] between the 20s: no red-zone chip, the away team attacks right', async () => {
        const html = await header('cfb', liveAt(cfb, 10), true);
        expect(strips(html)).toBe(1);
        expect(html).toContain('style="left:15%"');
        expect(html).toContain('bi-caret-right-fill');
        expect(html).toContain('CMU ball <i class="bi-arrow-right"></i>');
        expect(html).toContain('2nd &amp; 8 at CMU 15');
        expect(html).not.toContain('Red zone');
        // the end zones in each theme, as the page's game colours pick them
        expect(html).toMatch(/--ez-away:#[0-9a-f]{6};--ez-home:#[0-9a-f]{6};--ez-away-dark:#[0-9a-f]{6};--ez-home-dark:#[0-9a-f]{6}/);
    });
    test('a final game renders main\'s header even with the flag on', async () => {
        for (const [league, game] of [['cfb', cfb], ['nfl', nfl]] as const) {
            const snap = readFileSync(new URL(`./__ball_spot_byte_identity__/${league}-final.html`, import.meta.url), 'utf8');
            expect(await header(league, game, true)).toBe(snap);
        }
    });
    test('live, but after a touchdown (no scrimmage down): no strip', async () => {
        expect(strips(await header('cfb', liveAt(cfb, 178), true))).toBe(0);
    });
});

// the last play of a period, and the same live cut with ESPN's status for a break
const lastOfPeriod = (game: any, period: number) => game.plays.findLastIndex((p: any) => p.period?.number === period || p.period === period);
const atBreak = (game: any, period: number, name: 'STATUS_HALFTIME' | 'STATUS_END_PERIOD') => {
    const g = liveAt(game, lastOfPeriod(game, period));
    const st = g.header.competitions[0].status;
    g.header.competitions[0].status = { ...st, period, type: { ...st.type, name, state: 'in', description: name === 'STATUS_HALFTIME' ? 'Halftime' : 'End of Period' } };
    return g;
};

describe('ball-spot-strip at a break', () => {
    test('spotBreak: halftime, and the end of the 2nd, 4th and later periods; not the 1st or 3rd, nor play', () => {
        expect(spotBreak({ period: 2, type: { name: 'STATUS_HALFTIME' } })).toBe(true);
        expect([1, 2, 3, 4, 5].map((period) => spotBreak({ period, type: { name: 'STATUS_END_PERIOD' } }))).toEqual([false, true, false, true, true]);
        expect(spotBreak({ period: 2, type: { name: 'STATUS_IN_PROGRESS' } })).toBe(false);
        expect(spotBreak(undefined)).toBe(false);
    });
    test("halftime: no strip, though the half's last snap ends on a down (real fixtures)", async () => {
        for (const [league, game, ids] of [['nfl', nfl, NFL], ['cfb', cfb, CFB]] as const) {
            const i = lastOfPeriod(game, 2);
            // without the guard the strip would show this down, which is never played: the second half opens with a kickoff
            expect(ballSpot(latestSpotPlay(game.plays.slice(0, i + 1)), ids.home, ids.away), league).not.toBeNull();
            expect(strips(await header(league, atBreak(game, 2, 'STATUS_HALFTIME'), true)), league).toBe(0);
            expect(strips(await header(league, atBreak(game, 2, 'STATUS_END_PERIOD'), true)), league).toBe(0);
        }
    });
    test('spotBreak: a new period whose first play is not processed yet, after a restart', () => {
        const live = (period: number) => ({ period, type: { name: 'STATUS_IN_PROGRESS' } });
        // the 3rd period is on, the last play is the 2nd's (the kickoff is not in yet); college OT's period 5 after the 4th
        expect(spotBreak(live(3), { period: { number: 2 } })).toBe(true);
        expect(spotBreak(live(5), { period: 4 })).toBe(true);
        expect(spotBreak(live(3), { period: 1 })).toBe(true); // spans halftime
        // the breaks that carry the spot over, and a play of the current period
        expect(spotBreak(live(2), { period: { number: 1 } })).toBe(false);
        expect(spotBreak(live(4), { period: 3 })).toBe(false);
        expect(spotBreak(live(3), { period: 3 })).toBe(false);
        expect(spotBreak(live(3), null)).toBe(false);
        expect(spotBreak(live(3), { period: 'x' })).toBe(false);
    });
    test('the end of regulation: no strip (real fixtures)', async () => {
        for (const [league, game, ids] of [['nfl', nfl, NFL], ['cfb', cfb, CFB]] as const) {
            // the last snap with a down in the 4th period, cut there, at the end of the period
            const i = game.plays.findLastIndex((p: any, k: number) => k <= lastOfPeriod(game, 4) && ballSpot(p, ids.home, ids.away) && !/timeout/i.test(p.type?.text ?? ''));
            expect(i, league).toBeGreaterThan(lastOfPeriod(game, 3));
            const g = liveAt(game, i);
            const st = g.header.competitions[0].status;
            g.header.competitions[0].status = { ...st, period: 4, type: { ...st.type, name: 'STATUS_END_PERIOD', state: 'in', description: 'End of Period' } };
            expect(strips(await header(league, g, true)), league).toBe(0);
        }
    });
    test('the 3rd period is on, its kickoff not processed yet: no strip from the 2nd period', async () => {
        for (const [league, game, ids] of [['nfl', nfl, NFL], ['cfb', cfb, CFB]] as const) {
            const g = liveAt(game, lastOfPeriod(game, 2));
            expect(ballSpot(latestSpotPlay(g.plays), ids.home, ids.away), league).not.toBeNull();
            const st = g.header.competitions[0].status;
            g.header.competitions[0].status = { ...st, period: 3, type: { ...st.type, name: 'STATUS_IN_PROGRESS', state: 'in', description: 'In Progress' } };
            expect(strips(await header(league, g, true)), league).toBe(0);
        }
    });
    test('the ends of the 1st and 3rd periods carry the spot over: the strip stays', async () => {
        let carried = 0;
        for (const [league, game, ids] of [['nfl', nfl, NFL], ['cfb', cfb, CFB]] as const) {
            for (const period of [1, 3]) {
                const spot = ballSpot(latestSpotPlay(game.plays.slice(0, lastOfPeriod(game, period) + 1)), ids.home, ids.away);
                if (!spot) continue; // the period ended on a score or a kickoff: no down to carry
                expect(strips(await header(league, atBreak(game, period, 'STATUS_END_PERIOD'), true)), `${league} ${period}`).toBe(1);
                // and once the next period is on, before its first play
                const g = atBreak(game, period, 'STATUS_END_PERIOD');
                g.header.competitions[0].status = { ...g.header.competitions[0].status, period: period + 1, type: { ...g.header.competitions[0].status.type, name: 'STATUS_IN_PROGRESS' } };
                expect(strips(await header(league, g, true)), `${league} ${period + 1}`).toBe(1);
                carried++;
            }
        }
        expect(carried).toBeGreaterThanOrEqual(2);
    });
});
