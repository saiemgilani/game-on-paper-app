// 'bball-share-builder', ACC-2026-0171 (A): the 1080x1350 graphic's templates (basketball/shareGraphic.ts), laid out as
// draw steps and drawn on a recording fake of the canvas context. The bodies are the link cards' (statCard.test.ts
// holds their numbers); these check what the graphic adds: the shooting body, the layout and the drawing.
import { describe, expect, test, vi } from 'vitest';
import { GRAPHIC_H, GRAPHIC_W, THEMES, drawGraphic, teamGraphics, finalBody, finalStamp, fitPx, graphicOps, loadImage, sameSite, shootingCardBody, type GraphicOp } from '../../src/basketball/shareGraphic';
import { teamCardBody } from '../../src/basketball/statCard';
import type { BasketballCardBody } from '../../src/basketball/shareCard';
import type { TeamStrengthRow } from '../../src/resources/teamSeason';

const LINE = { attempts: 296, makes: 144, fg3a: 160, fg3m: 65, fgPct: 144 / 296, efgPct: (144 + 0.5 * 65) / 296, fg3Pct: 65 / 160 };
const NETS: TeamStrengthRow = {
    wins: 3, losses: 10, adj_off_rtg: 113.35, adj_def_rtg: 116.07, adj_net_rtg: -2.72, adj_off_rtg_rank: 19.0, adj_def_rtg_rank: 25.0,
    adj_net_rtg_rank: 23.0, adj_off_rtg_pct: null, adj_def_rtg_pct: null, adj_net_rtg_pct: null, sos: -0.09, sos_rank: 16.0, sos_pct: null,
    sos_n: 13, sov: -3.28, sov_rank: 27.0, sov_pct: null, sov_n: 3,
};
const GAME: BasketballCardBody = {
    away: { id: '1', abbr: 'ATL', name: 'Atlanta', score: 95, winner: false, color: 'c8102e', alternateColor: null, logo: 'https://a.espncdn.com/i/teamlogos/nba/500/atl.png' },
    home: { id: '19', abbr: 'ORL', name: 'Orlando', score: 120, winner: true, color: '0077c0', alternateColor: null, logo: 'https://a.espncdn.com/i/teamlogos/nba/500/orl.png' },
    detail: 'Final/OT', date: '2025-01-16T00:00Z', regulation: 4, plays: [[1, 0.5, 2880]], gei: 3.54,
};
const texts = (ops: GraphicOp[]) => ops.flatMap((o) => (o.op === 'text' ? [o.text] : []));

describe('the templates', () => {
    test("the shooting card is the page's line, formatted as the page prints it, on the link card's stamp and team", () => {
        const body = shootingCardBody(LINE, 'nba', 2027, { title: 'Luka Dončić', subtitle: 'LAL', teamId: 1610612747, tricode: 'LAL' });
        expect(body.stamp).toBe('NBA / 2026-27 regular season');
        expect(body.team.logo).toBe('https://a.espncdn.com/i/teamlogos/nba/500/lal.png');
        expect(body.tiles.map((t) => `${t.label} ${t.value}`)).toEqual(['FG 144/296', 'FG% 48.6%', 'eFG% 59.6%', '3P% 40.6%']);
    });
    test('a card draws its stamp, logo, title, subtitle, four tiles with their ranks, and the site, inside the canvas', () => {
        const ops = graphicOps({ id: 'ratings', label: 'Ratings card', kind: 'card', body: teamCardBody(NETS, 'nba', 2027, { team_id: 1610612751, tricode: 'BKN', name: 'Brooklyn Nets' }) }, 'light');
        expect(texts(ops)).toEqual(['NBA / 2026-27 regular season', 'Brooklyn Nets', 'BKN / 3-10', '-2.7', 'Adj. net rating', '#23',
            '113.3', 'Adj. offense', '#19', '116.1', 'Adj. defense', '#25', '-0.1', 'Strength of schedule', '#16',
            "Ratings per 100 possessions, adjusted for opponents; ranks are the producer's", 'gameonpaper.com']);
        expect(ops.find((o) => o.op === 'logo')).toMatchObject({ src: 'https://a.espncdn.com/i/teamlogos/nba/500/bkn.png', abbr: 'BKN' });
        for (const o of ops) {
            if (o.op === 'text') {
                expect(o.x).toBeGreaterThan(0); expect(o.x).toBeLessThan(GRAPHIC_W);
                expect(o.y).toBeGreaterThan(o.px * 0.7); expect(o.y).toBeLessThan(GRAPHIC_H);
                expect(o.maxW).toBeLessThanOrEqual(GRAPHIC_W);
            }
        }
        // two rows of two: the tiles' values sit in two columns and on two lines
        const values = ops.filter((o): o is Extract<GraphicOp, { op: 'text' }> => o.op === 'text' && o.px === 112);
        expect(new Set(values.map((v) => v.x)).size).toBe(2);
        expect(new Set(values.map((v) => v.y)).size).toBe(2);
    });
    test('the theme sets the colors and nothing else', () => {
        const tmpl = { id: 'final', label: 'Final score', kind: 'final' as const, body: finalBody(GAME) };
        const light = graphicOps(tmpl, 'light');
        const dark = graphicOps(tmpl, 'dark');
        expect(texts(dark)).toEqual(texts(light));
        expect(light.some((o) => o.op === 'text' && o.color === THEMES.light.ink)).toBe(true);
        expect(dark.some((o) => o.op === 'text' && o.color === THEMES.dark.ink)).toBe(true);
        expect(dark.some((o) => o.op === 'text' && o.color === THEMES.light.ink)).toBe(false);
    });
    test('a final: away left, home right, the winner in ink and the loser muted, the stamp in Eastern time, and the GEI', () => {
        const body = finalBody(GAME);
        expect(body).not.toHaveProperty('plays');
        const ops = graphicOps({ id: 'final', label: 'Final score', kind: 'final', body }, 'light');
        expect(texts(ops)).toEqual(['Atlanta', '95', 'Orlando', '120', 'Final/OT / Jan 15, 2025', '@', '3.54', 'Game Excitement Index', 'gameonpaper.com']);
        const score = (s: string) => ops.find((o) => o.op === 'text' && o.text === s) as Extract<GraphicOp, { op: 'text' }>;
        expect(score('95').x).toBeLessThan(score('120').x);
        expect(score('120').color).toBe(THEMES.light.ink);
        expect(score('95').color).toBe(THEMES.light.muted);
        expect(texts(graphicOps({ id: 'final', label: 'Final score', kind: 'final', body: { ...body, gei: null } }, 'light'))).not.toContain('Game Excitement Index');
    });
    test("the team page offers the ratings card only beside the season block's team_strength row", () => {
        const team = { team_id: 1610612751, tricode: 'BKN', name: 'Brooklyn Nets' };
        expect(teamGraphics(LINE, null, 'nba', 2027, team).map((t) => t.label)).toEqual(['Shooting card']);
        const both = teamGraphics(LINE, NETS, 'nba', 2027, team);
        expect(both.map((t) => t.label)).toEqual(['Shooting card', 'Ratings card']);
        expect(both[0].kind === 'card' && both[0].body.subtitle).toBe('BKN');
        expect(both[1].kind === 'card' && both[1].body.tiles[0].label).toBe('Adj. net rating');
    });
    test("the site's own art is read from the page's host (it sends no CORS header); ESPN's stays absolute", () => {
        expect(sameSite('https://gameonpaper.com/assets/img/wnba/cle.png')).toBe('/assets/img/wnba/cle.png');
        expect(sameSite('https://a.espncdn.com/i/teamlogos/nba/500/bkn.png')).toBe('https://a.espncdn.com/i/teamlogos/nba/500/bkn.png');
        expect(sameSite('https://gameonpaper.com.evil.test/x.png')).toBe('https://gameonpaper.com.evil.test/x.png');
        const body = { ...finalBody(GAME), home: { ...GAME.home, logo: 'https://gameonpaper.com/assets/img/wnba/cle.png' } };
        expect(graphicOps({ id: 'final', label: 'Final score', kind: 'final', body }, 'light').flatMap((o) => (o.op === 'logo' ? [o.src] : [])))
            .toEqual(['https://a.espncdn.com/i/teamlogos/nba/500/atl.png', '/assets/img/wnba/cle.png']);
    });
    test("the stamp says Final when ESPN's detail does not, and leaves out a date it cannot read", () => {
        expect(finalStamp('Final', '2025-01-16T00:00Z')).toBe('Final / Jan 15, 2025');
        expect(finalStamp(null, 'not a date')).toBe('Final');
        expect(finalStamp('5:32 - 3rd Quarter', '2025-01-16T00:00Z')).toBe('Final / Jan 15, 2025');
    });
});

/** A canvas context that records what it draws; text is 0.5em per character wide. */
function fakeCtx() {
    const calls: string[] = [];
    const ctx: any = {
        fillStyle: '', font: '', textAlign: 'start', textBaseline: 'alphabetic',
        fillRect: (x: number, y: number, w: number, h: number) => calls.push(`rect ${ctx.fillStyle} ${x},${y},${w},${h}`),
        fillText: (s: string, x: number, y: number) => calls.push(`text ${ctx.font} ${ctx.fillStyle} ${s} ${x},${y}`),
        measureText: (s: string) => ({ width: s.length * Number(/(\d+)px/.exec(ctx.font)![1]) * 0.5 }),
        drawImage: (_img: unknown, x: number, y: number, w: number, h: number) => calls.push(`image ${x},${y},${w},${h}`),
        beginPath: () => {},
        arc: (x: number, y: number, r: number) => calls.push(`disc ${ctx.fillStyle} ${x},${y},${r}`),
        fill: () => {},
    };
    return { ctx, calls };
}

describe('the drawing', () => {
    test('a text that is too wide shrinks 2px at a time until it fits, and no lower than 16px', () => {
        const { ctx } = fakeCtx();
        expect(fitPx(ctx, 'abcd', 40, true, 1000)).toBe(40); // 80 wide: fits
        expect(fitPx(ctx, 'abcd', 40, true, 60)).toBe(30); // 4 * 30 * 0.5 = 60
        expect(ctx.font).toBe('700 30px Chivo, "Fira Mono", serif');
        expect(fitPx(ctx, 'a'.repeat(200), 40, false, 10)).toBe(16);
    });
    test('the background, the bands, the texts and a logo fitted into its box both ways', async () => {
        const { ctx, calls } = fakeCtx();
        const ops: GraphicOp[] = [
            { op: 'band', x: 0, w: GRAPHIC_W, color: '#000000' },
            { op: 'logo', src: 'wide.png', abbr: 'BKN', color: '#000000', cx: 540, cy: 320, size: 260, plate: null },
            { op: 'text', x: 540, y: 540, text: 'Brooklyn Nets', px: 80, bold: true, color: '#212529', align: 'center', maxW: 936 },
            { op: 'text', x: 540, y: 600, text: '', px: 38, bold: false, color: '#6c757d', align: 'center', maxW: 936 },
        ];
        expect(await drawGraphic(ctx, ops, 'dark', async () => ({ width: 500, height: 250 }) as any)).toBe(1);
        expect(calls).toEqual([
            `rect ${THEMES.dark.bg} 0,0,${GRAPHIC_W},${GRAPHIC_H}`,
            'rect #000000 0,0,1080,24',
            'image 410,255,260,130',
            'text 700 80px Chivo, "Fira Mono", serif #212529 Brooklyn Nets 540,540',
        ]);
    });
    test("a logo that fails to load is the team's abbreviation in its color", async () => {
        const { ctx, calls } = fakeCtx();
        expect(await drawGraphic(ctx, [{ op: 'logo', src: 'gone.png', abbr: 'BKN', color: '#123456', cx: 540, cy: 320, size: 260, plate: null }], 'light', async () => null)).toBe(0);
        expect(calls.at(-1)).toBe('text 700 83px Chivo, "Fira Mono", serif #123456 BKN 540,351.2');
    });
    test('the dark theme sets each logo on a light disc, so a dark mark stays visible; the light theme does not', async () => {
        const tmpl = { id: 'final', label: 'Final score', kind: 'final' as const, body: finalBody(GAME) };
        for (const theme of ['light', 'dark'] as const) {
            const { ctx, calls } = fakeCtx();
            expect(await drawGraphic(ctx, graphicOps(tmpl, theme), theme, async () => ({ width: 100, height: 100 }) as any)).toBe(2);
            expect(calls.filter((c) => c.startsWith('disc'))).toEqual(theme === 'dark' ? ['disc #ffffff 270,400,186', 'disc #ffffff 810,400,186'] : []);
        }
    });
    test('a logo that never answers gives up, so the builder never waits forever', async () => {
        vi.stubGlobal('Image', class { set src(_: string) { /* never loads, never fails */ } });
        try { expect(await loadImage('https://a.espncdn.com/never.png', 20)).toBeNull(); } finally { vi.unstubAllGlobals(); }
    });
    test('a draw overtaken by a newer one leaves the canvas alone', async () => {
        const { ctx, calls } = fakeCtx();
        expect(await drawGraphic(ctx, graphicOps({ id: 'final', label: 'Final score', kind: 'final', body: finalBody(GAME) }, 'light'), 'light', async () => null, () => true)).toBeNull();
        expect(calls).toEqual([]);
    });
});
