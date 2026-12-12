/**
 * 'bball-share-builder' (preview), ACC-2026-0171 (A): a 1080x1350 portrait graphic (Instagram's feed size) that a
 * reader builds from what the basketball page already printed, picks a template and a light or dark theme, and
 * downloads or shares as a PNG. Three templates: the shooting card (player and team pages, the page's own line), the
 * ratings card (team page, the season block's team_strength row, the same body as the 1200x630 link card) and the
 * final score (game page, a final's link-card body).
 *
 * The ratings and final bodies are the link cards' (basketball/statCard.ts, basketball/shareCard.ts); the shooting body is
 * the page's own line (nba/data/aggregate.ts lineOf), formatted as the page prints it, so its percentages are the
 * located shots the page charts, not the producer's season row the player link card reads. The drawing is new. It runs
 * on a <canvas> in the browser (components/nba/ShareGraphicBuilder.svelte), not in the API's renderer
 * (python/share_card.py), because a change under python/ moves the processor's cache key and every cached game with it.
 * `graphicOps` lays a template out as plain draw steps (tested without a canvas); `drawGraphic` runs them.
 */
import { fmtInt, fmtPct } from '../nba/format';
import type { ShootingLine } from '../nba/data/aggregate';
import type { BasketballLeague } from '../utils/league';
import type { BasketballCardBody } from './shareCard';
import type { TeamStrengthRow } from '../resources/teamSeason';
import { cardTeam, stamp, teamCardBody, type StatCardBody } from './statCard';

export const GRAPHIC_W = 1080;
export const GRAPHIC_H = 1350;
const PAD = 72;

export type GraphicTheme = 'light' | 'dark';
/** The page's colors: white and Bootstrap's body ink, and dark-*.css's background and ink. */
export const THEMES: Record<GraphicTheme, { bg: string; ink: string; muted: string; plate: string | null }> = {
    light: { bg: '#ffffff', ink: '#212529', muted: '#6c757d', plate: null },
    dark: { bg: '#181a1b', ink: '#e8e6e3', muted: '#b2aba1', plate: '#ffffff' },
};

/** A final's link-card body without the WP line, which the graphic does not draw. */
export type FinalBody = Omit<BasketballCardBody, 'plays' | 'regulation'>;
export type GraphicTemplate =
    | { id: string; label: string; kind: 'card'; body: StatCardBody }
    | { id: string; label: string; kind: 'final'; body: FinalBody };

export type GraphicOp =
    | { op: 'text'; x: number; y: number; text: string; px: number; bold: boolean; color: string; align: 'left' | 'center' | 'right'; maxW: number }
    /** `plate`: a light disc behind the logo on the dark theme, where a dark mark would vanish */
    | { op: 'logo'; src: string; abbr: string; color: string; cx: number; cy: number; size: number; plate: string | null }
    | { op: 'band'; x: number; w: number; color: string };

/** The page's own shooting line as a card body: FG, FG%, eFG% and 3P%, formatted as the page prints them. */
export function shootingCardBody(line: ShootingLine, league: BasketballLeague, season: number, subject: { title: string; subtitle: string | null; teamId: number; tricode: string }): StatCardBody {
    return {
        stamp: stamp(league, season),
        title: subject.title,
        subtitle: subject.subtitle,
        team: cardTeam(league, season, subject.teamId, subject.tricode),
        tiles: [
            { value: `${fmtInt(line.makes)}/${fmtInt(line.attempts)}`, label: 'FG', rank: null },
            { value: fmtPct(line.fgPct), label: 'FG%', rank: null },
            { value: fmtPct(line.efgPct), label: 'eFG%', rank: null },
            { value: fmtPct(line.fg3Pct), label: '3P%', rank: null },
        ],
        note: null,
    };
}

/** The team page's templates: the shooting card, and the ratings card where the season block read a team_strength row. */
export function teamGraphics(line: ShootingLine, strength: TeamStrengthRow | null | undefined, league: BasketballLeague, season: number, team: { team_id: number; tricode: string; name: string }): GraphicTemplate[] {
    const shooting: GraphicTemplate = { id: 'shooting', label: 'Shooting card', kind: 'card', body: shootingCardBody(line, league, season, { title: team.name, subtitle: team.tricode, teamId: team.team_id, tricode: team.tricode }) };
    return strength ? [shooting, { id: 'ratings', label: 'Ratings card', kind: 'card', body: teamCardBody(strength, league, season, team) }] : [shooting];
}

/** A final's link-card body, slimmed to what the graphic draws. */
export function finalBody({ plays: _plays, regulation: _regulation, ...rest }: BasketballCardBody): FinalBody {
    return rest;
}

const hex = (c: string | null, fallback: string) => (c ? `#${c.replace('#', '')}` : fallback);
/** The link cards name the site's own art absolutely (for the API); the browser reads it from whatever host serves the page. */
export const sameSite = (url: string) => url.replace(/^https:\/\/gameonpaper\.com(?=\/)/, '');
/** "Final / Dec 5, 2026", as the link card's stamp (python/share_card.py render_basketball), in Eastern time. */
export function finalStamp(detail: string | null, date: string): string {
    const d = new Date(date);
    const day = Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
    return [detail?.startsWith('Final') ? detail : 'Final', day].filter(Boolean).join(' / ');
}

function cardOps(body: StatCardBody, t: (typeof THEMES)[GraphicTheme]): GraphicOp[] {
    const color = hex(body.team.color, t.muted);
    const text = (y: number, s: string, px: number, bold: boolean, c: string, x = GRAPHIC_W / 2, maxW = GRAPHIC_W - 2 * PAD): GraphicOp =>
        ({ op: 'text', x, y, text: s, px, bold, color: c, align: 'center', maxW });
    const ops: GraphicOp[] = [
        { op: 'band', x: 0, w: GRAPHIC_W, color },
        text(120, body.stamp, 34, false, t.muted),
        { op: 'logo', src: sameSite(body.team.logo), abbr: body.team.abbr, color, cx: GRAPHIC_W / 2, cy: 320, size: 260, plate: t.plate },
        text(540, body.title, 80, true, t.ink),
    ];
    if (body.subtitle) ops.push(text(605, body.subtitle, 38, false, t.muted));
    const tiles = body.tiles.slice(0, 4);
    // two columns; up to two tiles sit on one row in the middle of the space
    const rows = tiles.length > 2 ? [790, 1040] : [900];
    tiles.forEach((tile, i) => {
        const x = tiles.length === 1 ? GRAPHIC_W / 2 : (i % 2 === 0 ? GRAPHIC_W / 4 : (3 * GRAPHIC_W) / 4);
        const y = rows[Math.floor(i / 2)];
        const w = GRAPHIC_W / 2 - PAD;
        ops.push(text(y, tile.value, 112, true, t.ink, x, w), text(y + 58, tile.label, 34, false, t.muted, x, w));
        if (tile.rank) ops.push(text(y + 106, tile.rank, 32, true, t.ink, x, w));
    });
    if (body.note) ops.push(text(1236, body.note, 26, false, t.muted));
    ops.push(text(1296, 'gameonpaper.com', 34, true, t.muted));
    return ops;
}

function finalOps(body: FinalBody, t: (typeof THEMES)[GraphicTheme]): GraphicOp[] {
    const text = (x: number, y: number, s: string, px: number, bold: boolean, c: string, maxW = GRAPHIC_W - 2 * PAD): GraphicOp =>
        ({ op: 'text', x, y, text: s, px, bold, color: c, align: 'center', maxW });
    const ops: GraphicOp[] = [];
    // away on the left and home on the right, as the page's header and the link card set them
    ([[body.away, GRAPHIC_W / 4, 0], [body.home, (3 * GRAPHIC_W) / 4, GRAPHIC_W / 2]] as const).forEach(([side, cx, x]) => {
        const color = hex(side.color, t.muted);
        const w = GRAPHIC_W / 2 - PAD;
        ops.push(
            { op: 'band', x, w: GRAPHIC_W / 2, color },
            { op: 'logo', src: sameSite(side.logo), abbr: side.abbr, color, cx, cy: 400, size: 300, plate: t.plate },
            text(cx, 640, side.name, 52, true, t.ink, w),
            text(cx, 860, side.score == null ? '' : String(side.score), 200, true, side.winner ? t.ink : t.muted, w),
        );
    });
    ops.push(text(GRAPHIC_W / 2, 140, finalStamp(body.detail, body.date), 38, true, t.muted), text(GRAPHIC_W / 2, 420, '@', 60, false, t.muted, 80));
    if (body.gei != null) ops.push(text(GRAPHIC_W / 2, 1080, body.gei.toFixed(2), 96, true, t.ink), text(GRAPHIC_W / 2, 1136, 'Game Excitement Index', 34, false, t.muted));
    ops.push(text(GRAPHIC_W / 2, 1296, 'gameonpaper.com', 34, true, t.muted));
    return ops;
}

/** The template laid out on a 1080x1350 canvas, top to bottom, as draw steps. */
export function graphicOps(template: GraphicTemplate, theme: GraphicTheme): GraphicOp[] {
    const t = THEMES[theme];
    return template.kind === 'card' ? cardOps(template.body, t) : finalOps(template.body, t);
}

/** The subset of CanvasRenderingContext2D drawGraphic uses (a fake in tests). */
export type GraphicContext = Pick<CanvasRenderingContext2D, 'fillStyle' | 'font' | 'textAlign' | 'textBaseline' | 'fillRect' | 'fillText' | 'measureText' | 'drawImage' | 'beginPath' | 'arc' | 'fill'>;
type LoadedImage = { width: number; height: number } & CanvasImageSource;

/** The site's stack (index.css): Chivo, then Fira Mono, then serif. */
const fontOf = (px: number, bold: boolean) => `${bold ? 700 : 400} ${px}px Chivo, "Fira Mono", serif`;
/** The text's size, shrunk 2px at a time (to 16px at least) until it fits its width, as the link card shrinks it. */
export function fitPx(ctx: Pick<GraphicContext, 'font' | 'measureText'>, text: string, px: number, bold: boolean, maxW: number): number {
    ctx.font = fontOf(px, bold);
    while (px > 16 && ctx.measureText(text).width > maxW) {
        px -= 2;
        ctx.font = fontOf(px, bold);
    }
    return px;
}

/**
 * A logo with crossOrigin="anonymous", or null when it fails or takes over 8 s. ESPN's CDN is CORS-open; the site's own
 * art (the WNBA's defunct franchises) sends no CORS header, so `graphicOps` makes it root-relative: same-origin on any host.
 */
export function loadImage(src: string, timeoutMs = 8000): Promise<LoadedImage | null> {
    return new Promise((resolve) => {
        const img = new Image();
        const timer = setTimeout(() => resolve(null), timeoutMs);
        img.crossOrigin = 'anonymous'; // a non-CORS answer fails to load rather than taint the canvas and block the export
        img.onload = () => { clearTimeout(timer); resolve(img); };
        img.onerror = () => { clearTimeout(timer); resolve(null); };
        img.src = src;
    });
}

/**
 * Draws the steps on a 1080x1350 context and says how many logos it drew as images. A logo that fails to load is its
 * abbreviation in the team's color. `stale` says, once the logos are in, that a newer draw has started, so this one
 * leaves the canvas to it (and returns null).
 */
export async function drawGraphic(ctx: GraphicContext, ops: GraphicOp[], theme: GraphicTheme, load: (src: string) => Promise<LoadedImage | null> = loadImage, stale = () => false): Promise<number | null> {
    const images = await Promise.all(ops.map((o) => (o.op === 'logo' ? load(o.src) : null)));
    if (stale()) return null;
    let logos = 0;
    ctx.fillStyle = THEMES[theme].bg;
    ctx.fillRect(0, 0, GRAPHIC_W, GRAPHIC_H);
    ctx.textBaseline = 'alphabetic';
    ops.forEach((o, i) => {
        if (o.op === 'band') {
            ctx.fillStyle = o.color;
            ctx.fillRect(o.x, 0, o.w, 24);
        } else if (o.op === 'text') {
            if (!o.text) return;
            fitPx(ctx, o.text, o.px, o.bold, o.maxW);
            ctx.fillStyle = o.color;
            ctx.textAlign = o.align;
            ctx.fillText(o.text, o.x, o.y);
        } else {
            const img = images[i];
            if (o.plate) {
                ctx.fillStyle = o.plate;
                ctx.beginPath();
                ctx.arc(o.cx, o.cy, o.size * 0.62, 0, 2 * Math.PI);
                ctx.fill();
            }
            if (img && img.width && img.height) {
                logos++;
                const k = Math.min(o.size / img.width, o.size / img.height); // fit the box both ways
                ctx.drawImage(img, o.cx - (img.width * k) / 2, o.cy - (img.height * k) / 2, img.width * k, img.height * k);
            } else {
                fitPx(ctx, o.abbr, Math.round(o.size * 0.32), true, o.size);
                ctx.fillStyle = o.color;
                ctx.textAlign = 'center';
                ctx.fillText(o.abbr, o.cx, o.cy + o.size * 0.12);
            }
        }
    });
    return logos;
}
