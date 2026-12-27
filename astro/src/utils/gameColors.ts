// Team colors, theme contrast and game pair selection. No schedule or metric dependencies.
export type RGBColor = { r: number, g: number, b: number};
export const STANDARD_THEME_COLOR = "#2394fd"
export const STANDARD_THEME_BACKGROUND_RGBA = "rgba(35, 148, 253, 0.25)"
export const STANDARD_THEME_HOVER_RGBA = "rgba(35, 148, 253, 0.5)"

export const WHITE_THEME_COLOR = "#ffffff"
export const WHITE_THEME_BACKGROUND_RGBA = "rgba(255, 255, 255, 0.25)"
export const WHITE_THEME_HOVER_RGBA = "rgba(255, 255, 255, 0.5)"

export const BLACK_THEME_COLOR = "#000000"
export const BLACK_THEME_BACKGROUND_RGBA = "rgba(0, 0, 0, 0.25)"
export const BLACK_THEME_HOVER_RGBA = "rgba(0, 0, 0, 0.5)"

export function hexToRgb(hex: string | null | undefined): RGBColor | null {
    if (!hex) {
        return null;
    }
    var result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? {
        r: parseInt(result[1], 16),
        g: parseInt(result[2], 16),
        b: parseInt(result[3], 16)
    } : null;
}

function componentToHex(c: number): string {
  var hex = c.toString(16);
  return hex.length == 1 ? "0" + hex : hex;
}

export function rgbToHex(color?: RGBColor | null): string | null {
    if (!color) {
        return null;
    }

    return "#" + componentToHex(color.r) + componentToHex(color.g) + componentToHex(color.b);
}

export function determineLuminance(color: string): number | null {
    const rgb = hexToRgb(color)
    if (rgb) {
        return ((0.2126*rgb.r) + (0.7152*rgb.g) + (0.0722*rgb.b)) / 255
    }
    return null;
}

// https://stackoverflow.com/a/52453462
function deltaE(rgbA: number[], rgbB: number[]): number {
    let labA = rgb2lab(rgbA);
    let labB = rgb2lab(rgbB);
    let deltaL = labA[0] - labB[0];
    let deltaA = labA[1] - labB[1];
    let deltaB = labA[2] - labB[2];
    let c1 = Math.sqrt(labA[1] * labA[1] + labA[2] * labA[2]);
    let c2 = Math.sqrt(labB[1] * labB[1] + labB[2] * labB[2]);
    let deltaC = c1 - c2;
    let deltaH = deltaA * deltaA + deltaB * deltaB - deltaC * deltaC;
    deltaH = deltaH < 0 ? 0 : Math.sqrt(deltaH);
    let sc = 1.0 + 0.045 * c1;
    let sh = 1.0 + 0.015 * c1;
    let deltaLKlsl = deltaL / (1.0);
    let deltaCkcsc = deltaC / (sc);
    let deltaHkhsh = deltaH / (sh);
    let i = deltaLKlsl * deltaLKlsl + deltaCkcsc * deltaCkcsc + deltaHkhsh * deltaHkhsh;
    return i < 0 ? 0 : Math.sqrt(i);
}

function rgb2lab(rgb: number[]): number[] {
    let r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255, x, y, z;
    r = (r > 0.04045) ? Math.pow((r + 0.055) / 1.055, 2.4) : r / 12.92;
    g = (g > 0.04045) ? Math.pow((g + 0.055) / 1.055, 2.4) : g / 12.92;
    b = (b > 0.04045) ? Math.pow((b + 0.055) / 1.055, 2.4) : b / 12.92;
    x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
    y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 1.00000;
    z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
    x = (x > 0.008856) ? Math.pow(x, 1/3) : (7.787 * x) + 16/116;
    y = (y > 0.008856) ? Math.pow(y, 1/3) : (7.787 * y) + 16/116;
    z = (z > 0.008856) ? Math.pow(z, 1/3) : (7.787 * z) + 16/116;
    return [(116 * y) - 16, 500 * (x - y), 200 * (y - z)]
}

/**
 * Normalize an ESPN team color into a usable CSS hex.
 * ESPN omits `color` entirely for some schools (LIU 2341, West Florida 110242,
 * most non-FBS), which used to throw on `.startsWith` and 500 the team page /
 * kill DriveChart hydration. Always returns a paintable color.
 */
export function teamColorHex(color: string | null | undefined, fallback: string = STANDARD_THEME_COLOR): string {
    const c = (color ?? "").trim();
    if (!c) return fallback;
    return c.startsWith("#") ? c : `#${c}`;
}

export function adjustTeamColorsForContrast(awayTeam: { color?: string, alternateColor?: string }, homeTeam: { color?: string, alternateColor?: string }): RGBColor[] {
    let awayTeamColor = hexToRgb(awayTeam.color) || { r: 0, g: 0, b: 255 }
    let homeTeamColor = hexToRgb(homeTeam.color) || { r: 255, g: 0, b: 0 }

    // if the homeTeamColor and the awayTeamColor are too similar, make the awayTeam use their alt
    let dEHome = deltaE([awayTeamColor.r, awayTeamColor.g, awayTeamColor.b], [homeTeamColor.r, homeTeamColor.g, homeTeamColor.b])
    if (dEHome <= 49 && awayTeam.alternateColor != null) {
        awayTeamColor = hexToRgb(awayTeam.alternateColor) || { r: 0, g: 0, b: 255 }
        console.log(`updating away team color from primary ${JSON.stringify(hexToRgb(awayTeam.color))} to alt: ${JSON.stringify(awayTeamColor)}`)
        if (deltaE([awayTeamColor.r, awayTeamColor.g, awayTeamColor.b], [homeTeamColor.r, homeTeamColor.g, homeTeamColor.b]) <= 49) {
            awayTeamColor = hexToRgb(awayTeam.color) || { r: 0, g: 0, b: 255 }
            console.log(`resetting away team color from alt ${JSON.stringify(hexToRgb(awayTeam.alternateColor))} from alt: ${JSON.stringify(awayTeamColor)} bc of similarity`)
        }
    }

    // if either color is too similar to white, use gray
    let colors = [homeTeamColor, awayTeamColor]
    var adjusted = false;
    colors.forEach((clr, idx) => {
        var dEBackground = deltaE([clr.r, clr.g, clr.b], [255,255,255])
        if (dEBackground <= 49) {
            adjusted = true;
            if (idx == 0) {
                homeTeamColor = hexToRgb("#CCCCCC") || { r: 204, g: 204, b: 204 }
            } else {
                awayTeamColor = hexToRgb("#CCCCCC") || { r: 204, g: 204, b: 204 }
            }
            console.log(`updating color at index ${idx} to gray bc of background`)
        }
    })

    // if both colors are now gray, reset the homeTeamColor
    let dEHomeAdj = deltaE([awayTeamColor.r, awayTeamColor.g, awayTeamColor.b], [homeTeamColor.r, homeTeamColor.g, homeTeamColor.b])
    if (dEHomeAdj <= 49 && adjusted) {
        homeTeamColor = hexToRgb(homeTeam.color) || { r: 255, g: 0, b: 0 }
        console.log(`resetting home color to ${JSON.stringify(homeTeamColor)} because of similarity to gray away color`)
    }

    return [awayTeamColor, homeTeamColor]
}

export function adjustColorForContrast(primaryColor: RGBColor, altColor: RGBColor, comparisonColor: RGBColor): RGBColor {
    // const compColor = (isDarkMode) ? hexToRgb("#000000") : hexToRgb("#FFFFFF")
    let dEBGTeam = deltaE([primaryColor.r, primaryColor.g, primaryColor.b], [comparisonColor.r, comparisonColor.g, comparisonColor.b])
    let dEBGAlt = deltaE([altColor.r, altColor.g, altColor.b], [comparisonColor.r, comparisonColor.g, comparisonColor.b])

    var teamColor = primaryColor;
    if (dEBGTeam > 49) {
        teamColor = primaryColor
        console.log(`set team color to primary ${JSON.stringify(primaryColor)} because no similarity to background`)
    } else if (dEBGTeam <= 49 && dEBGAlt > 49) {
        teamColor = altColor
        console.log(`set team color to alt ${JSON.stringify(altColor)} because of similarity to background`)
    } else {
        teamColor = primaryColor
        console.log(`set team color to primary ${JSON.stringify(primaryColor)} because backup`)
    }

    return teamColor
}

// ---------------------------------------------------------------------------
// One colour decision per game (flag 'game-colours'). The page decides once
// and hands the same pairs to every chart, so the drive chart, the WP/EP
// charts, the radar and the Deserved Win % bars can no longer disagree.
//
// A pair is usable when the two colours are far enough apart (CIE ΔE2000) and
// each reads on the page background. The light and dark themes get a pair
// each, so a dark team colour stays true on the light theme and is only lifted
// where the dark theme needs it. Consumers pick the pair with the site's own
// theme switch, `prefers-color-scheme` (dark-game.css, DarkModeLogos).
// ---------------------------------------------------------------------------

export type GameColors = { home: string, away: string };
export type ThemedGameColors = { light: GameColors, dark: GameColors };
/** The page backgrounds: `body` in bootstrap/base.css (light) and dark-game.css (dark). */
export const GAME_BACKGROUNDS = { light: "#ffffff", dark: "#181a1b" } as const;
/**
 * Pairs closer than this read as one team. Calibrated on every 2004-2026 CFB
 * game's ESPN header colours: below 20, same-hue pairs (maroon/red,
 * navy/royal) still look like one colour at chart line width; it flags 22%
 * of games, where the old ΔE94 <= 49 rule flagged 64%.
 */
export const GAME_COLOR_MIN_DELTA_E = 20;
/** Each colour against its theme's background (WCAG ratio). */
export const GAME_COLOR_MIN_CONTRAST = 2.5;

type TeamColorSource = { id?: unknown, team_id?: unknown, color?: string | null, alternateColor?: string | null, alt_color?: string | null } | null | undefined;

/**
 * 'nfl-team-colors' (ACC-2026-0378): NFL colours that ESPN's header gets wrong for a game chart, by ESPN team
 * id, read before the team's own. Denver leads with its orange (ESPN lists navy first); Philadelphia's second colour is
 * its kelly green, not black, so a midnight-green-vs-navy or -black game has a colour that separates.
 */
export const NFL_TEAM_COLOR_OVERRIDES: Record<string, { color?: string, alternateColor?: string }> = {
    '7': { color: '#fc4c02', alternateColor: '#0a2343' }, // DEN
    '21': { alternateColor: '#4c9f38' }, // PHI
};
/** Two dark colours (each L* below NFL_DARK_L) read as one at chart line width well past ΔE 20: they must be this far apart. */
export const NFL_DARK_PAIR_MIN_DELTA_E = 30;
const NFL_DARK_L = 30, NFL_DIM_L = 45;
/**
 * Chicago's near-black navy is the one NFL colour that still reads as the opponent's just past 30 on light (ACC-2026-0642:
 * 32.8 from Green Bay's green). Closer than this, Chicago charts in its orange there; no other team changes. Every ESPN
 * pairing it touches (CLE, DET, GB, JAX, NYJ) goes from 31.7-32.8 apart to 34.2-56.2.
 */
export const NFL_BEARS_NAVY_MIN_DELTA_E = 33;
const NFL_BEARS_ID = '3';
/**
 * Miami's teal still reads as a mid blue just past 20 apart: 21.7 from the Chargers' team_info blue, 20.2 from Detroit's.
 * A pick with the teal closer than this charts Miami in its orange, in either theme; the opponent keeps the colour picked
 * for it. Under 20, pickGameColors has already moved one of the two, which can be the opponent.
 */
export const NFL_DOLPHINS_TEAL_MIN_DELTA_E = 22;
const NFL_DOLPHINS_ID = '15';
/** Philadelphia charts in midnight green or kelly, so its opponent never shows a green of its own. */
const NFL_ALL_GREEN_ID = '21';

/** Green from lime to aqua (hue 120-215). Near-grays and Jacksonville's blue-teal (hue 222) are not. */
function isGreen(hex: string): boolean {
    const [, a, b] = hexToLab(hex);
    const hue = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
    return Math.hypot(a, b) >= 8 && hue >= 120 && hue <= 215;
}

/**
 * pickGameColors for an NFL game under 'nfl-team-colors': the overrides above, and a theme whose pick is two dark colours
 * closer than NFL_DARK_PAIR_MIN_DELTA_E re-picked at it (so PHI at LV is kelly vs black, not midnight vs black). Each
 * theme judges its own pick: on light, two darks are L* < 30; the dark theme lifts every colour to read on its background
 * (L* ~38 and up), so there two dimmed colours are L* < 45. A clear pair under 30 (kelly vs silver) is left alone: its
 * re-pick would fall to the dimmed colours.
 *
 * Then the Eagles against a green team (NM-0570): a theme whose pick leaves the opponent green is re-picked with the
 * opponent's first colour that is not (Packers gold, Dolphins orange, Seahawks navy, Jets white shown gray on light). An
 * opponent with only greens keeps the pair it had.
 */
export function pickNflGameColors(home: TeamColorSource | TeamColorSource[], away: TeamColorSource | TeamColorSource[]): ThemedGameColors {
    const teamId = (src: TeamColorSource | TeamColorSource[]): string =>
        String((Array.isArray(src) ? src : [src]).map((s) => s?.id ?? s?.team_id).find((v) => v !== null && v !== undefined));
    const withOverride = (src: TeamColorSource | TeamColorSource[]): TeamColorSource[] => {
        const list = Array.isArray(src) ? src : [src];
        const o = NFL_TEAM_COLOR_OVERRIDES[teamId(src)];
        return o ? [o, ...list] : list;
    };
    const h = withOverride(home), a = withOverride(away);
    const base = pickGameColors(h, a);
    const light = murky(base.light, NFL_DARK_L), dark = murky(base.dark, NFL_DIM_L);
    const strict = light || dark ? pickGameColors(h, a, GAME_BACKGROUNDS, NFL_DARK_PAIR_MIN_DELTA_E) : base;
    const picked = { light: light ? strict.light : base.light, dark: dark ? strict.dark : base.dark };

    const first = (colors: unknown[]) => colors.map(validTeamHex).find((c) => c !== null);
    // the Bears: orange in place of a navy too close to the opponent's colour, on light only (the dark theme lifts the navy)
    const bearsHome = teamId(home) === NFL_BEARS_ID;
    if (bearsHome || teamId(away) === NFL_BEARS_ID) {
        const bears = bearsHome ? h : a, side = bearsHome ? 'home' : 'away';
        const navy = first(bears.map((s) => s?.color)), orange = first(bears.flatMap((s) => [s?.alternateColor, s?.alt_color]));
        if (orange && picked.light[side] === navy && deltaE2000(picked.light.home, picked.light.away) < NFL_BEARS_NAVY_MIN_DELTA_E) {
            picked.light = pickGameColors(bearsHome ? { color: orange } : h, bearsHome ? a : { color: orange }, GAME_BACKGROUNDS, NFL_DARK_PAIR_MIN_DELTA_E).light;
        }
    }

    // the Dolphins: orange in place of a teal too close to the opponent's colour
    const dolphinsHome = teamId(home) === NFL_DOLPHINS_ID;
    if (dolphinsHome || teamId(away) === NFL_DOLPHINS_ID) {
        const dolphins = dolphinsHome ? h : a, side = dolphinsHome ? 'home' : 'away';
        const teal = first(dolphins.map((s) => s?.color)), orange = first(dolphins.flatMap((s) => [s?.alternateColor, s?.alt_color]));
        for (const theme of ['light', 'dark'] as const) {
            const pair = picked[theme];
            if (!orange || pair[side] !== teal || deltaE2000(pair.home, pair.away) >= NFL_DOLPHINS_TEAL_MIN_DELTA_E) continue;
            picked[theme] = pickGameColors({ color: dolphinsHome ? orange : pair.home }, { color: dolphinsHome ? pair.away : orange })[theme];
        }
    }

    const eaglesHome = teamId(home) === NFL_ALL_GREEN_ID;
    if (!eaglesHome && teamId(away) !== NFL_ALL_GREEN_ID) return picked;
    const opponent = eaglesHome ? a : h, side = eaglesHome ? 'away' : 'home';
    const other = opponent.flatMap((s) => [s?.color]).concat(opponent.flatMap((s) => [s?.alternateColor, s?.alt_color]))
        .map(validTeamHex).find((c) => c !== null && !isGreen(c));
    if (!other) return picked;
    const swapped = pickGameColors(eaglesHome ? h : { color: other }, eaglesHome ? { color: other } : a, GAME_BACKGROUNDS, NFL_DARK_PAIR_MIN_DELTA_E);
    return {
        light: isGreen(picked.light[side]) ? swapped.light : picked.light,
        dark: isGreen(picked.dark[side]) ? swapped.dark : picked.dark,
    };
}

/** Two colours both darker than L* `maxL` and closer than NFL_DARK_PAIR_MIN_DELTA_E: they read as one team. */
function murky(p: GameColors, maxL: number): boolean {
    return hexToLab(p.home)[0] < maxL && hexToLab(p.away)[0] < maxL && deltaE2000(p.home, p.away) < NFL_DARK_PAIR_MIN_DELTA_E;
}

/**
 * pickGameColors for a basketball game (ACC-2026-0642): on light, a pick of two dark colours takes the NFL's stricter gap, so
 * the Spurs at the Knicks is black against orange, not black against navy (29.9 apart). The dark theme keeps its pick: it
 * lifts both colours, and a wider gap there turns reds pink. With ESPN's colours it changes 34 of the NBA's 870 pairings,
 * 21 of the WNBA's 210 and about 8% of the college ones.
 */
export function pickBasketballGameColors(home: TeamColorSource | TeamColorSource[], away: TeamColorSource | TeamColorSource[]): ThemedGameColors {
    const base = pickGameColors(home, away);
    if (!murky(base.light, NFL_DARK_L)) return base;
    return { light: pickGameColors(home, away, GAME_BACKGROUNDS, NFL_DARK_PAIR_MIN_DELTA_E).light, dark: base.dark };
}

/** '#rrggbb' or null. team_info carries the literal strings 'null' / '#null' for a missing colour. */
function validTeamHex(value: unknown): string | null {
    const m = /^#?([a-f\d]{6})$/i.exec(String(value ?? "").trim());
    return m ? `#${m[1].toLowerCase()}` : null;
}

function rgbArrayToHex(rgb: number[]): string {
    return "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

function hexToLab(hex: string): number[] {
    const c = hexToRgb(hex)!;
    return rgb2lab([c.r, c.g, c.b]);
}

// inverse of rgb2lab (D65, sRGB), clamped into gamut
function lab2rgb([L, A, B]: number[]): number[] {
    const fy = (L + 16) / 116, fx = A / 500 + fy, fz = fy - B / 200;
    const f = (t: number) => (t ** 3 > 0.008856) ? t ** 3 : (t - 16 / 116) / 7.787;
    const x = 0.95047 * f(fx), y = f(fy), z = 1.08883 * f(fz);
    const lin = [
        x * 3.2406 + y * -1.5372 + z * -0.4986,
        x * -0.9689 + y * 1.8758 + z * 0.0415,
        x * 0.0557 + y * -0.2040 + z * 1.0570,
    ];
    return lin.map((v) => {
        const s = v > 0.0031308 ? 1.055 * Math.pow(v, 1 / 2.4) - 0.055 : 12.92 * v;
        return Math.max(0, Math.min(1, s)) * 255;
    });
}

/** CIEDE2000 colour difference between two hex colours. */
export function deltaE2000(hexA: string, hexB: string): number {
    const [L1, a1, b1] = hexToLab(hexA), [L2, a2, b2] = hexToLab(hexB);
    const rad = Math.PI / 180;
    const Cm = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
    const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
    const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
    const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    const hue = (ap: number, bp: number) => (ap === 0 && bp === 0) ? 0 : ((Math.atan2(bp, ap) / rad) + 360) % 360;
    const h1 = hue(a1p, b1), h2 = hue(a2p, b2);
    const dL = L2 - L1, dC = C2p - C1p;
    let dh = 0;
    if (C1p * C2p !== 0) dh = Math.abs(h2 - h1) <= 180 ? h2 - h1 : (h2 - h1 > 180 ? h2 - h1 - 360 : h2 - h1 + 360);
    const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh * rad / 2);
    const Lm = (L1 + L2) / 2, Cmp = (C1p + C2p) / 2;
    let Hm = h1 + h2;
    if (C1p * C2p !== 0) Hm = Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : (h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2);
    const T = 1 - 0.17 * Math.cos((Hm - 30) * rad) + 0.24 * Math.cos(2 * Hm * rad) + 0.32 * Math.cos((3 * Hm + 6) * rad) - 0.20 * Math.cos((4 * Hm - 63) * rad);
    const dTheta = 30 * Math.exp(-(((Hm - 275) / 25) ** 2));
    const Rc = 2 * Math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25 ** 7));
    const Sl = 1 + 0.015 * (Lm - 50) ** 2 / Math.sqrt(20 + (Lm - 50) ** 2);
    const Sc = 1 + 0.045 * Cmp, Sh = 1 + 0.015 * Cmp * T;
    const Rt = -Math.sin(2 * dTheta * rad) * Rc;
    return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
}

/** WCAG 2 contrast ratio between two hex colours. */
export function contrastRatio(hexA: string, hexB: string): number {
    const lum = (hex: string) => {
        const c = hexToRgb(hex)!;
        const [r, g, b] = [c.r, c.g, c.b].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [hi, lo] = [lum(hexA), lum(hexB)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

/**
 * The home and away colours for a game, one pair per theme: one decision, used
 * by every chart.
 *
 * Each team's `primary` / `alt` is the first valid colour across its sources,
 * so pass `[teamInfoRow, espnHeaderTeam]` to let ESPN fill a team_info 'null'.
 * Each theme runs the same scorer against its own background. Candidates, in
 * order: both primaries, away alt, home alt, both alts. The first pair that is
 * ΔE2000 >= GAME_COLOR_MIN_DELTA_E apart with each colour >= GAME_COLOR_MIN_CONTRAST
 * against the background wins, so the primaries are kept whenever they work.
 * Failing that, the same candidates with each unreadable colour's L* moved
 * just far enough from the background to read; failing that, both colours'
 * L* move, within the range where each still reads, least total movement
 * first (ties keep home's closer to its own), until they separate. If no
 * readable pair separates, the widest readable separation found.
 * Deterministic, and never the clashing pair.
 */
export function pickGameColors(
    home: TeamColorSource | TeamColorSource[],
    away: TeamColorSource | TeamColorSource[],
    backgrounds: { light: string, dark: string } = GAME_BACKGROUNDS,
    minDeltaE: number = GAME_COLOR_MIN_DELTA_E,
): ThemedGameColors {
    const slots = (src: TeamColorSource | TeamColorSource[]) => {
        const list = Array.isArray(src) ? src : [src];
        const first = (pick: (s: NonNullable<TeamColorSource>) => unknown[]) =>
            list.flatMap((s) => (s ? pick(s) : [])).map(validTeamHex).find((c) => c !== null) ?? null;
        const alt = first((s) => [s.alternateColor, s.alt_color]);
        return { primary: first((s) => [s.color]) ?? alt ?? STANDARD_THEME_COLOR, alt };
    };
    const h = slots(home), a = slots(away);
    const candidates = [[h.primary, a.primary], [h.primary, a.alt], [h.alt, a.primary], [h.alt, a.alt]]
        .filter((p): p is [string, string] => p[0] !== null && p[1] !== null);
    return {
        light: pickPairOn(candidates, backgrounds.light, minDeltaE),
        dark: pickPairOn(candidates, backgrounds.dark, minDeltaE),
    };
}

function pickPairOn(candidates: [string, string][], background: string, minDeltaE: number): GameColors {
    const readable = (c: string) => contrastRatio(c, background) >= GAME_COLOR_MIN_CONTRAST;
    const apart = (x: string, y: string) => deltaE2000(x, y) >= minDeltaE;
    const withLightness = (c: string, L: number) => { const lab = hexToLab(c); return rgbArrayToHex(lab2rgb([L, lab[1], lab[2]])); };
    // the side with room to read: darker on a light background, lighter on a dark one
    const dir = hexToLab(background)[0] >= 50 ? -1 : 1;
    // nearest L* at which the colour reads on this background
    const readableVariant = (c: string) => {
        if (readable(c)) return c;
        const L0 = hexToLab(c)[0];
        for (let k = 1; k <= 100; k++) {
            const v = withLightness(c, L0 + dir * k);
            if (readable(v)) return v;
        }
        return c;
    };

    for (const [x, y] of candidates) if (readable(x) && readable(y) && apart(x, y)) return { home: x, away: y };
    const variants = candidates.map(([x, y]) => [readableVariant(x), readableVariant(y)]);
    for (const [x, y] of variants) if (apart(x, y)) return { home: x, away: y };

    // move both colours' L* within the range where each still reads, least total
    // movement first; keep the widest readable separation seen in case nothing clears
    const [x, y] = variants[0];
    const readableShifts = (c: string) => {
        const L0 = hexToLab(c)[0];
        const byShift: string[][] = []; // byShift[|k|] = readable variants moved |k| in L*
        for (let k = -100; k <= 100; k++) {
            if (L0 + k < 0 || L0 + k > 100) continue;
            const v = k === 0 ? c : withLightness(c, L0 + k);
            if (readable(v)) (byShift[Math.abs(k)] ??= []).push(v);
        }
        return byShift;
    };
    const xs = readableShifts(x), ys = readableShifts(y);
    let best: GameColors = { home: x, away: y }, bestDE = deltaE2000(x, y);
    for (let total = 1; total <= 200; total++) {
        for (let i = 0; i <= total; i++) {
            for (const hx of xs[i] ?? []) for (const hy of ys[total - i] ?? []) {
                const d = deltaE2000(hx, hy);
                if (d >= minDeltaE) return { home: hx, away: hy };
                if (d > bestDE) { best = { home: hx, away: hy }; bestDE = d; }
            }
        }
    }
    return best;
}
