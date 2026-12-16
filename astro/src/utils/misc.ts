import type { ESPNCompetition, ESPNScheduleEvent, ESPNTeam, ESPNCompetitor, ESPNStatus } from "../resources/espn";
import { MEME_LIST, SDV_BASE_METRIC_TITLES, FBS_CONFERENCES, SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_UNRANKED_COLUMNS, teamBoardColumns, TEAM_SEASON_PCTILES, NATIONAL_TRENDS_METRICS } from "./constants";
import { teamLogoUrl, leaguePath, type League } from "./league";
import { GLOBAL_GROUP_LIST } from "../resources/schedule"
import type { ResolvedMetric } from "../resources/metricRegistry";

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

export enum SpiceLevel {
    WATER = 'testing',
    BELL = 'none',
    SERRANO = 'close-late',
    CAYENNE = 'ranked-upset',
    GHOST = 'ranked-close-late',
    REAPER = 'fcs-upset'
}

// G12: the words for each border colour. The scoreboard legend and the card's
// text cue (flag 'spice-cues') both read this one map, in this order.
export const SPICE_LABEL: Record<SpiceLevel, string | null> = {
    [SpiceLevel.WATER]: null,
    [SpiceLevel.BELL]: null,
    [SpiceLevel.SERRANO]: 'Close late',
    [SpiceLevel.CAYENNE]: 'Upset watch',
    [SpiceLevel.GHOST]: 'Ranked, close late',
    [SpiceLevel.REAPER]: 'FCS upset',
};

// What "close late" means, for the legend's Green and Orange rows (after the label): calculateSpiceLevel's isLateInGame
// and its margins, kept beside it so the rule and its description change together. Inside the late window, two scores
// (9-16) need 2:00 left in the period (clock % 900), one score (8 or fewer) 1:00, and under 8 counts at any clock; Q4
// 0:00 is not late. A college overtime has no clock (ESPN sends 0:00), so it is the under-8 rule. Orange is the
// 2:00/1:00 branch in the 4th quarter only: the final minute and overtime fall through to Green's under-8 rule.
// (Yellow and Red are checked first and have their own rows.) No apostrophes: the legend tests read the raw HTML.
export const SPICE_WHEN: Partial<Record<SpiceLevel, string>> = {
    [SpiceLevel.SERRANO]: ': the last 8:00 of the 4th quarter or overtime, within 16 points (two scores);'
        + ' inside the last 2:00, within 8 (one score); inside the last 1:00, or in a college overtime, within 7',
    [SpiceLevel.GHOST]: ': the same, in the 4th quarter with 1:00 or more left; inside the last 1:00, and in overtime, the Green rule applies',
};

const QUARTER_ORDINALS = ['1st', '2nd', '3rd', '4th'];

/** The quarter an end-of-period play closes, from its text: the NFL feed's "END QUARTER 4", college's "End of 4th Quarter". */
export function endedQuarter(text: string | null | undefined): number | null {
    const m = text?.match(/^\s*END\s+(?:QUARTER\s+([1-4])|OF\s+([1-4])(?:ST|ND|RD|TH)\s+QUARTER)\b/i);
    return m ? Number(m[1] ?? m[2]) : null;
}

/**
 * ESPN's status line for a football game, except between periods (STATUS_END_PERIOD): there ESPN can move `period` on
 * before the break ends, so a tied game at the end of regulation read "End of OT" while its last play said
 * "END QUARTER 4" (ACC-2026-0385). When the last play's period is an earlier quarter, the line names that quarter, in
 * ESPN's own words ("End of 4th Quarter", short "End of 4th"). `playPeriod` is the last play's period: the game page has
 * it on the play, the scoreboard reads it from the play's text (endedQuarter).
 */
export function footballStatusDetail(status: ESPNStatus, playPeriod: number | null | undefined, short = false): string {
    const detail = short ? status.type.shortDetail : status.type.detail;
    if (status.type.name !== 'STATUS_END_PERIOD' || playPeriod == null || !(playPeriod >= 1 && playPeriod <= 4) || playPeriod >= status.period) return detail;
    const q = QUARTER_ORDINALS[playPeriod - 1];
    return short ? `End of ${q}` : `End of ${q} Quarter`;
}

// The scoreboard card's border level (moved verbatim from GameThumb.astro so
// the legend's claims can be tested; test/spiceLevel.test.ts). Changes since: "FCS leading" is strict, so a tied
// FBS-FCS game is not an FCS upset; and since 2026-12-04 "late" is the last 8:00 of the 4th quarter or any overtime
// period, whatever its status (it was the last 5:00 of either half, and an in-progress overtime).
// The NFL has no rankings and no FBS/FCS split, so a pro game is never Yellow, Orange or Red, whatever ESPN sends: its
// AFC group id is "8", which FBS_CONFERENCES reads as the SEC. The NFL legend lists Gray and Green only on that rule.
export function calculateSpiceLevel(g: ESPNScheduleEvent, league?: string): SpiceLevel {
    const college = league !== 'nfl';
    const homeScore = cleanScore(g.competitions[0].competitors[0].score);
    const awayScore = cleanScore(g.competitions[0].competitors[1].score);
    if (!g.status) {
        return SpiceLevel.BELL;
    }

    const period = g.status.period;
    const clock = g.status.clock;
    const homeConferenceId = g.competitions[0].competitors[0].team.conferenceId;
    const awayConferenceId = g.competitions[0].competitors[1].team.conferenceId;
    const homeRank = college ? (g.competitions[0].competitors[0].curatedRank?.current ?? 99) : 99;
    const awayRank = college ? (g.competitions[0].competitors[1].curatedRank?.current ?? 99) : 99;
    
    if (g.status.type.completed == true || period < 1 || g.status.type.name.includes("STATUS_SCHEDULED") || g.status.type.detail.includes("Cancel") || g.status.type.detail.includes("Postpone")) {
        return SpiceLevel.BELL;
    }

    if ((period == 2 && (Math.abs(homeScore - awayScore) > 38))
        || (period == 3 && (Math.abs(homeScore - awayScore) > 28))
        || (period == 4 && (Math.abs(homeScore - awayScore) > 22))) {
        return SpiceLevel.BELL; // garbage time
    }
    // Late = overtime, or the last 8:00 of the 4th quarter (owner, 2026-12-04, ACC-2026-0139). The end of the first half
    // no longer counts: a one-point 2nd quarter was "Close late". Q4 at 0:00 (end of regulation) is unchanged: not late.
    // Finals, scheduled, cancelled and postponed games returned above, so an overtime here is live, between periods
    // (STATUS_END_PERIOD) or delayed included.
    var isLateInGame = period > 4 || (period == 4 && clock <= 480 && clock > 0);
    var isMiddleHalf = g.status.type.name.includes("STATUS_IN_PROGRESS") && (period >= 3 && clock <= 450 && clock > 0);
    var isEarlyGame = g.status.type.name.includes("STATUS_IN_PROGRESS") && (period == 1 && clock >= 450);

    var oneScoreDriveTime = ((clock % 900) >= 60);
    var twoScoreDriveTime = ((clock % 900) >= 120);
    var oneScorePossibleByTrailingTeam = (oneScoreDriveTime && (Math.abs(homeScore - awayScore) >= 0 && Math.abs(homeScore - awayScore) <= 8));
    var twoScoresPossibleByTrailingTeam = (twoScoreDriveTime && (Math.abs(homeScore - awayScore) >= 9 && Math.abs(homeScore - awayScore) <= 16));
    var fbsVsFcsGame = college && ((!FBS_CONFERENCES.includes(homeConferenceId) && FBS_CONFERENCES.includes(awayConferenceId)) || (!FBS_CONFERENCES.includes(awayConferenceId) && FBS_CONFERENCES.includes(homeConferenceId)))
    var homeFcsLeading = college && (!FBS_CONFERENCES.includes(homeConferenceId) && FBS_CONFERENCES.includes(awayConferenceId) && (homeScore - awayScore) > 0);
    var awayFcsLeading = college && (FBS_CONFERENCES.includes(homeConferenceId) && !FBS_CONFERENCES.includes(awayConferenceId) && (homeScore - awayScore) < 0)

    if ((isMiddleHalf && (oneScorePossibleByTrailingTeam || twoScoresPossibleByTrailingTeam)) && ((homeRank < 26 && awayRank > 25)
    || (awayRank < 26 && homeRank > 25))) {
        return SpiceLevel.CAYENNE;
    }
    
    if (!isEarlyGame && fbsVsFcsGame && (homeFcsLeading || awayFcsLeading)) {
        return SpiceLevel.REAPER;
    }
    
    if (isLateInGame && (oneScorePossibleByTrailingTeam || twoScoresPossibleByTrailingTeam)) {
        // Orange is the 4th quarter's only (the legend says so): an overtime is Green, ranked or not, whatever clock it sends
        if (homeRank < 26 && awayRank < 26 && period == 4) {
            return SpiceLevel.GHOST;
        } else {
            return SpiceLevel.SERRANO;
        }
    }
    
    if (isLateInGame && (Math.abs(homeScore - awayScore) >= 0 && Math.abs(homeScore - awayScore) < 8)) {
        return SpiceLevel.SERRANO;
    }

    return SpiceLevel.BELL;
}


export function cleanUpParams(payload: any): any {
    let query = {...payload};
    for (let param in query) { 
        if (query[param] === undefined /* In case of undefined assignment */
            || query[param] === null 
            || query[param] === ""
        ) {    
            delete query[param];
        }
    }
    return query;
}

// async function ping(url) {
//     let check = { "status": 404 };
//     try {
//         check = await axios.get(url)
//         return { "status": check.status } 
//     } catch (err) {
//         console.error(`Error while checking status of ${url}: ${err}`)
//         return { "status": 500 };
//     }
// }

export async function sleep(sec: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, sec * 1000);
  });
}

export async function waitForElement(document: HTMLDocument, id: string, delay: number = 0.1, maxTimeout: number = 1.0): Promise<HTMLElement> {
    let target = null;
    let sumDelay = 0;
    while (target == null) {
        console.log(`Waiting for id ${id} to be available...`)
        target = document.getElementById(id)
        if (target) {
            console.log(`id ${id} found, rendering chart`)
            break;
        } else if (sumDelay < maxTimeout) {
            console.log(`id ${id} not available, sleeping for ${delay} sec...`)
            await sleep(delay)
            sumDelay += delay
        } else {
            throw Error(`waiting for id ${id} has taken longer than maxTimeout of ${maxTimeout} sec`)
        }
    }
    return target
}

// function generateChecksum(game) {
//     return crypto.createHash('sha256').update(JSON.stringify(game)).digest('hex');
// }


// https://stackoverflow.com/questions/8273047/javascript-function-similar-to-python-range
export function range(start: number, end: number): number[] {
    return Array.from(Array(end + 1).keys()).slice(start);
}

/** "2004 to 2025", a single year, or a placeholder when a table returned nothing (never "undefined"). */
export function yearRange(seasons: number[]): string {
    const s = [...new Set(seasons)].sort();
    if (s.length === 0) return 'none yet';
    return s.length > 1 ? `${s[0]} to ${s[s.length - 1]}` : `${s[0]}`;
}

/** "2024", "2024 and 2026", "2023, 2024, and 2026": a list the way a sentence says it, Oxford comma included. */
export function joinWithAnd(items: (string | number)[]): string {
    if (items.length < 2) return items.join('');
    if (items.length === 2) return `${items[0]} and ${items[1]}`;
    return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

export function roundNumber(value: string | number | undefined | null, power10: number, fixed: number): string {
    if (typeof value == "number") {
        value = `${value}`;
    }
    // round once, at the printed precision: rounding to power10 then toFixed(fixed) rounds twice (4.946 -> 4.95 -> "5.0")
    const p = Math.min(power10, fixed)
    const x = parseFloat(value || "0")
    // half away from zero for either sign (-0.25 -> "-0.3", as 0.25 -> "0.3"); Math.round alone rounds -2.5 up to -2
    // toPrecision(12) first drops float noise: 0.5495 * 100 is 54.949999..., which must still round to 55.0. Past 1e11
    // the scaled value has more than 12 integer digits, which toPrecision(12) would drop, so it is left as is there.
    const scaled = Math.abs(x) * Math.pow(10, p)
    const out = (Math.sign(x) * Math.round(scaled < 1e11 ? Number(scaled.toPrecision(12)) : scaled) / Math.pow(10, p)).toFixed(fixed)
    // toFixed keeps the sign of a value that rounds to zero ("-0", "-0.00")
    return /^-0(\.0*)?$/.test(out) ? out.slice(1) : out
}

/**
 * A player stat as the tables print it (times `multiplier`, `roundNumber`, then `suffix`), or '' when the producer
 * has no value: null, "NA" or anything else that reads as NaN or Infinity. A table cell holding it is blank, as the
 * consistency columns' cells are, never "NaN", "NaN%" or a 0 the producer never published. A value is read by
 * `numberOrNull` (the whole string or nothing), so a malformed "12abc" is blank too, not 12. A value so large that
 * `roundNumber`'s `x * 10 ** power10` overflows is blank too, never "Infinity".
 */
export function formatStat(value: unknown, power10: number, fixed: number, multiplier = 1, suffix = ''): string {
    const v = numberOrNull(value);
    const scaled = v === null ? NaN : v * multiplier;
    return Number.isFinite(scaled * 10 ** power10) ? roundNumber(scaled, power10, fixed) + suffix : '';
}

/**
 * A whole count (yards, plays, games) as the football stat surfaces print it: grouped by thousands with
 * `toLocaleString('en-US')` ("4,191") when `group` is on ('football-count-grouping', read per request by the caller),
 * else the value exactly as it came, so a render with the flag off is byte-for-byte today's. A rate or a decimal never
 * goes through it. A value that is not a finite number (null, '', "NA") also comes back unchanged.
 */
export function groupCount<T>(value: T, group: boolean): T | string {
    if (!group) return value;
    const v = numberOrNull(value);
    // a whole count only: a fractional value (never expected in a count) is left as it came rather than cut to 3 decimals
    return v === null || !Number.isInteger(v) ? value : v.toLocaleString('en-US');
}

/** A leader line ("0.42 EPA/play, 70 rec, 819 yds"): its parts joined by ", ", a part that is '' (a rate the
 *  producer did not publish, from `formatStat`) left out rather than printed as 0.00 or NaN. */
export function statLine(...parts: string[]): string {
    return parts.filter((s) => s !== '').join(', ');
}

/**
 * Text that is safe inside an HTML attribute or a text node. For the handful of
 * places that build markup as a string (the admin dashboard's tables) rather
 * than letting Astro escape it.
 */
export function escapeHtml(value: unknown): string {
    return String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
}

/**
 * A usable number, or null. The one guard for "did this field carry a number":
 * null, undefined, "", "NA" and anything non-finite (NaN, Infinity) read null.
 * Every caller that used to re-declare its own finite-number check uses this.
 */
export function finiteNumber(value: unknown): number | null {
    if (value === null || value === undefined || value === '' || value === 'NA') return null;
    const n = typeof value === 'number' ? value : parseFloat(String(value));
    return Number.isFinite(n) ? n : null;
}

/** A rate stored as a fraction, in percentage points. Null stays null. */
export function toPercent(value: unknown): number | null {
    const n = finiteNumber(value);
    return n === null ? null : n * 100;
}

/**
 * Present-and-finite, so a column the producer did not publish reads as absent
 * rather than as a zero. The three formatters below are the only ones the site
 * needs for a producer-backed table cell -- they live here, beside
 * `roundNumber`, rather than being re-declared per component.
 */
export function numberOrNull(v: unknown): number | null {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    // the WHOLE string or nothing: `parseFloat` reads a numeric prefix, so a
    // malformed producer value ("12abc") used to render and aggregate as 12
    const text = v.trim();
    if (text === '' || text === 'NA') return null;
    const x = Number(text);
    return Number.isFinite(x) ? x : null;
}

/**
 * Yards per play for one team's box-score row, sack yardage included.
 *
 * The payload's `yards_per_play` is the processor's statYardage over scrimmage
 * plays (interception returns zeroed), so the yards a sack lost are in it, as they
 * are in SDV's season `yardsplay` and the percentiles the Binion box ranks against.
 * `(pass_yards + rush_yards) / scrimmage_plays` is not the same number: those two
 * are the parsed receiving and rushing yards, a sack is a dropback with neither,
 * and the sum reads high by what the sacks lost (2025: 1,507 of 1,912 team-games
 * had a sack; 0.20 yards per play on average, 1.57 at most).
 *
 * Null when the team has no scrimmage plays, so a table prints a dash, not 0.00.
 */
export function offenseYardsPerPlay(team: Record<string, any> | null | undefined): number | null {
    const plays = numberOrNull(team?.scrimmage_plays);
    if (!plays) return null;
    const perPlay = numberOrNull(team?.yards_per_play);
    if (perPlay !== null) return perPlay;
    const yards = numberOrNull(team?.off_yards);
    return yards === null ? null : yards / plays;
}

/** A numeric cell: `roundNumber` when there is a number, an em dash when there is not. */
export function formatNumber(v: unknown, fixed: number, power10: number = 2): string {
    const x = numberOrNull(v);
    return x === null ? "—" : roundNumber(x, power10, fixed);
}

/** A 0-1 rate as a percentage ("48.0%"), or an em dash when absent. */
export function formatPercent(v: unknown, fixed: number = 1): string {
    const x = numberOrNull(v);
    return x === null ? "—" : `${roundNumber(x * 100, 2, fixed)}%`;
}

/**
 * How a producer metric prints in a table cell, by kind: rates as percentages,
 * counts to one or two places, and drive start (yards to goal) as a yardline,
 * the way the game page's box score prints it. One spec, so tables that show the
 * same kind of number cannot drift apart.
 */
export const METRIC_FORMATS = {
    pct: { multiplier: 100, fixed: 1, suffix: '%' },
    num1: { multiplier: 1, fixed: 1, suffix: '' },
    num2: { multiplier: 1, fixed: 2, suffix: '' },
    // "Own 28" / "Opp 44" in whole yards; `fixed` is for a margin, which is a
    // distance between two starts rather than a spot, so it prints as signed yards
    yardline: { multiplier: 1, fixed: 1, suffix: '' },
} as const;
export type MetricFormat = keyof typeof METRIC_FORMATS;

/** A metric cell per `METRIC_FORMATS`: an em dash when absent, signed when it is a margin. */
export function formatMetricValue(value: unknown, format: MetricFormat, signed = false): string {
    const x = numberOrNull(value);
    if (x === null) return "—";
    if (format === 'yardline' && !signed) return `${x >= 50 ? "Own" : "Opp"} ${roundNumber(x >= 50 ? 100 - x : x, 2, 0)}`;
    const { multiplier, fixed, suffix } = METRIC_FORMATS[format];
    const shown = multiplier * x;
    return (signed ? generateMarginalString(shown, 2, fixed) : roundNumber(shown, 2, fixed)) + suffix;
}

/**
 * Decimal places for a metric cell: an explicit 0 means zero places, a missing
 * value means one. Shared by both BinionBoxScore twins so the guard cannot
 * drift between them (`decimalPoints || 1` silently turns an explicit 0 into 1).
 */
export function metricDecimalPoints(decimalPoints: number | null | undefined): number {
    return decimalPoints ?? 1;
}

export function hexToRgb(hex: string): RGBColor | null {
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

export function getNumberWithOrdinal(n: number): string {
    let s = ["th", "st", "nd", "rd"];
    let v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function toTitleCase(str: string) {
  return str.replace(
    /\w\S*/g,
    text => text.charAt(0).toUpperCase() + text.substring(1).toLowerCase()
  );
}


export function toUnique<T>(a: T[]): T[] {
    return a.sort().filter(function(item, pos, ary) {
        return !pos || item != ary[pos - 1];
    });
}

export function formatDown(down: number, playType: string): string {
    if (playType.includes("Kickoff")) {
        return "Kickoff"
    } else if (playType.includes("Extra Point") || playType.includes("Conversion")) {
        return "PAT"
    } else if (down > -1) {
        return getNumberWithOrdinal(down)
    } else {
        return `${down}`;
    }
}

export function formatYardline(yardsToEndzone: number, offenseAbbreviation: string, defenseAbbreviation: string, playType: string): string {
    if (yardsToEndzone == 50) {
        return "50";
    } else if (yardsToEndzone < 50) {
        return `${defenseAbbreviation} ${yardsToEndzone}`
    } else if (playType?.includes("Kickoff") ?? false) {
        return `${defenseAbbreviation} ${100 - yardsToEndzone}`
    } else {
        return `${offenseAbbreviation} ${100 - yardsToEndzone}`
    }
}

export function formatDistance(period: number, down: number, type: string, distance: number, yardline: number): string {
    if (period >= 5 && down == 0) {
        return "2PT"
    }
    var dist = (distance == 0 || yardline <= distance) ? "Goal" : distance
    var downForm = formatDown(down, type)
    if (downForm.includes("Kickoff") || downForm.includes("PAT")) {
        return downForm
    } else {
        return downForm + " & " + dist
    }
}

export function tryDivide(value: number, denom: number): number {
    if (!denom) {
        return 0
    }
    return value / denom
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

export function getCurrentViewport(document: HTMLDocument, window: Window): 'xs' | 'sm' | 'md' | 'lg' | 'xl' {
// https://stackoverflow.com/a/8876069
    const width = Math.max(
        document.documentElement.clientWidth,
        window.innerWidth || 0
    )
    if (width <= 576) return 'xs'
    if (width <= 768) return 'sm'
    if (width <= 992) return 'md'
    if (width <= 1200) return 'lg'
    return 'xl'
}

export function getImageSizeForViewport(viewport: 'xs' | 'sm' | 'md' | 'lg' | 'xl'): number {
    switch (viewport) {
        case 'xs':
        case 'sm':
            return 25;
        case 'md':
        case 'lg':
        case 'xl':
            return 37.5;
    }
}

export function getTitleSizeForViewport(viewport: 'xs' | 'sm' | 'md' | 'lg' | 'xl'): number {
    switch (viewport) {
        case 'xs':
        case 'sm':
            return 15;
        case 'md':
        case 'lg':
        case 'xl':
            return 20;
    }
}

export function getAxisTitleSizeForViewport(viewport: 'xs' | 'sm' | 'md' | 'lg' | 'xl'): number {
    switch (viewport) {
        case 'xs':
        case 'sm':
            return 10
        case 'md':
        case 'lg':
        case 'xl':
            return 15;
    }
}

/**
 * Normalize an ESPN team color into a usable CSS hex.
 * ESPN omits `color` entirely for some schools (LIU 2341, West Florida 110242,
 * most non-FBS), which used to throw on `.startsWith` and 500 the team page /
 * kill DriveChart hydration. Always returns a paintable color.
 */
/**
 * Join class names, dropping anything falsy.
 *
 * Interpolating an optional class straight into a template literal renders the
 * string "undefined" into the class attribute when it is not set -- which is
 * what put `class="row border rounded m-2 mb-4 undefined spice-level-none"` on
 * every game card on the scoreboard and home page.
 */
export function cx(...parts: (string | false | null | undefined)[]): string {
    return parts.filter(Boolean).join(" ");
}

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
 * 'nfl-team-colors' (preview, ACC-2026-0378): NFL colours that ESPN's header gets wrong for a game chart, by ESPN team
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
 * pickGameColors for an NFL game under 'nfl-team-colors': the overrides above, and a theme whose pick is two dark colours
 * closer than NFL_DARK_PAIR_MIN_DELTA_E re-picked at it (so PHI at LV is kelly vs black, not midnight vs black). Each
 * theme judges its own pick: on light, two darks are L* < 30; the dark theme lifts every colour to read on its background
 * (L* ~38 and up), so there two dimmed colours are L* < 45. A clear pair under 30 (kelly vs silver) is left alone: its
 * re-pick would fall to the dimmed colours.
 */
export function pickNflGameColors(home: TeamColorSource | TeamColorSource[], away: TeamColorSource | TeamColorSource[]): ThemedGameColors {
    const withOverride = (src: TeamColorSource | TeamColorSource[]): TeamColorSource[] => {
        const list = Array.isArray(src) ? src : [src];
        const id = list.map((s) => s?.id ?? s?.team_id).find((v) => v !== null && v !== undefined);
        const o = id === undefined ? undefined : NFL_TEAM_COLOR_OVERRIDES[String(id)];
        return o ? [o, ...list] : list;
    };
    const h = withOverride(home), a = withOverride(away);
    const base = pickGameColors(h, a);
    const murky = (p: GameColors, maxL: number) => hexToLab(p.home)[0] < maxL && hexToLab(p.away)[0] < maxL
        && deltaE2000(p.home, p.away) < NFL_DARK_PAIR_MIN_DELTA_E;
    const light = murky(base.light, NFL_DARK_L), dark = murky(base.dark, NFL_DIM_L);
    if (!light && !dark) return base;
    const strict = pickGameColors(h, a, GAME_BACKGROUNDS, NFL_DARK_PAIR_MIN_DELTA_E);
    return { light: light ? strict.light : base.light, dark: dark ? strict.dark : base.dark };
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

export function calculateCumulativeSums(arr: number[]): number[] {
    const cumulativeSum = (sum => (value: number) => sum += value)(0);
    return arr.map(cumulativeSum);
}

/** Is THIS team id on a meme list? The one place the list is consulted. */
export function isMemeTeam(id: unknown): boolean {
    if (id === null || id === undefined || id === "") return false
    return MEME_LIST.includes(Number(id))
}

/**
 * A piece of text lowercased when the team it belongs to is on a meme list.
 *
 * `cleanField` reads the id off the ROW, which is right when the row is a team
 * and wrong when it is not: a player's game log row carries HIS team's id, so
 * every opponent in it was lowercased once his team made the list (review on
 * #267). Anything that names a team other than the row's own -- an opponent, a
 * player -- names the id it means here instead.
 */
export function cleanTextForTeam(text: unknown, teamId: unknown): string {
    const s = text === null || text === undefined ? "" : String(text)
    return isMemeTeam(teamId) ? s.toLocaleLowerCase() : s
}

export function cleanField(team: any, field: string): string {
    if (!team) {
        return ""
    }

    if ([team.pos_team_id, team.team_id, team.teamId, team.id].some(isMemeTeam)) {
        return team[field]?.toLocaleLowerCase() || ""
    }
    return team[field] || ""
}

export function cleanAbbreviation(team: any): string {
    return cleanField(team, "abbreviation")
}

export function cleanName(team: any): string {
    return cleanField(team, "name")
}

export function cleanLocation(team: any): string {
    return cleanField(team, "location")
}

export function cleanNickname(team: any): string {
    return cleanField(team, "nickname")
}

export function translateValue(input: number, inMin: number, inMax: number, outMin: number, outMax: number): number {
  var leftRange = inMax - inMin;
  var rightRange = outMax - outMin;
  var scaledValue = (input - inMin) / leftRange;
  return outMin + (scaledValue * rightRange);
}

export function retrieveValue(dictionary: any, key: string): string {
    const subKeys = key.split('.')
    let sub = dictionary;
    for (const k of subKeys) {
        if (sub) {
            sub = sub[k];
        }
    }
    return sub;
}


export function getPercentileKey(metric: string): string {
    // a margin is centered on 0, not a level: it has no ladder column (the default
    // below hands the metric back, which the ladder rows do not carry)
    const cleanedMetric = (
        metric
            .replace("_off", "")
            .replace("_def", "")
    )
    switch (cleanedMetric) {
        case "EPAplay": 
            return "EPAplay";
        case "yardsplay": 
            return "yardsplay";
        case "success": 
            return "success";
        case "EPAplay_pass": 
            return "EPAdropback";
        case "yardsplay_pass": 
            return "yardsdropback";
        case "success_pass": 
            return "pass_success";
        case "EPAplay_rush": 
            return "EPArush";
        case "yardsplay_rush": 
            return "yardsrush";
        case "success_rush": 
            return "rush_success";
        case "havoc": 
            return "havoc";
        case "explosive_pass":
            return "pass_explosive";
        case "explosive_rush":
            return "rush_explosive";
        case "opportunity_rate":
            return "opportunity_run";
        case "line_yards":
            return "lineyards";
        case "play_stuffed":
            return "play_stuffed";
        case "explosive":
            return "explosive";
        case "nonExplosiveEpaPerPlay":
            return "nonExplosiveEpaPerPlay";
        case "early_down_EPA":
            return "early_down_EPA";
        case "late_down_success":
            return "late_down_success";
        case "third_down_distance":
            return "third_down_distance";
        default:
            return metric;
    }
}

/** 'team-season-bands': one metric's team-season ladder points, one per season and pctile (retrieveTeamSeasonPercentiles
 *  rows carry the team_summaries column name, so a margin matches its own rows -- no ladder-key translation). */
export function teamSeasonBandsFor(rows: { season: number, metric: string, values: number[] }[], metric: string): { season: number, pctile: number, value: number }[] {
    return rows.filter(r => r.metric === metric).flatMap(r => r.values.map((value, i) => ({ season: r.season, pctile: TEAM_SEASON_PCTILES[i], value })));
}

/** 'team-season-bands': the team_summaries offense column whose team-season distribution National Trends draws for
 *  its `sort` key (EPAplay -> EPAplay_off, pass_success -> success_off_pass, ...); undefined for a ladder-only metric
 *  (dropbacks, GEI, ...), which keeps the team-game ladder. */
/** National Trends' chart and y-axis title for its sort key; an unknown key falls back to the team-metric title. */
export function nationalTrendsTitle(metric: string): string {
    return NATIONAL_TRENDS_METRICS.find(m => m.key === metric)?.title ?? generateTeamMetricTitle(metric);
}

export function nationalSeasonBandMetric(metric: string): string | undefined {
    return Object.keys(SDV_TEAM_METRIC_CATEGORIES.offensive).find(k => getPercentileKey(k) === metric);
}

export function generateColorRampValue(input: number | undefined | null, max: number, inverted: boolean = false): string | null {
    if (!input && input != 0) {
        return null;
    }
    
    let value = inverted ? (max - input) / max : (input) / max
    let step = Math.round(value / 0.1)
    let clampedStep = Math.min(Math.max(step, 0), 9)

    if (clampedStep == 4 || clampedStep == 5) {
        return null
    } else {
        return `hulk-bg-level-${clampedStep}`
    }
}

const SIDE_PREFIX = { off: "Off", def: "Def", margin: "Net" } as const;

/** `resolve` ('metric-registry', F13; chartBuilder.ts passes the registry's resolveMetric): its label first, so a
 *  column the legacy lookup misses (pass_rate_off, xpass_rate_off, ... lose their pass_ prefix to the strip below)
 *  still gets a title. A suffixed (_rank/_pct/_n) or unregistered column keeps the legacy title. Without it: the
 *  legacy title only. A parameter, not an import, so the registry ships only in the chart builder's island. */
export function generateTeamMetricTitle(metric: string, resolve?: (column: string) => ResolvedMetric | null): string {
    const r = resolve?.(metric);
    if (r && !r.suffix) return r.side ? `${SIDE_PREFIX[r.side]} ${r.label}` : r.label;
    const cleanedMetric = metric.replace("_def","").replace("_off","").replace("net_","").replace("off_","").replace("def_","").replace("_margin","").replace("_pass","").replace("_rush","").replace("pass_","").replace("rush_","")

    let title = SDV_BASE_METRIC_TITLES[cleanedMetric] || metric

    let prefix = ""
    if (metric.includes("_off") || metric.includes("off_")) {
        prefix = "Off"
    } else if (metric.includes("_def") || metric.includes("def_")) {
        prefix = "Def"
    } else if (metric.includes("_margin") || metric.includes("net_")) {
        prefix = "Net"
    } 
    
    if (metric.includes("_pass")) {
        if (title.includes("Play")) {
            title = title.replace("Play", "Dropback")
        } else if (!title.startsWith("Pass")) {
            title = `Pass ${title}`
        }
    } else if (metric.includes("_rush")) {
        if (title.includes("Play")) {
            title = title.replace("Play", "Rush")
        } else if (!title.startsWith("Rush")) {
            title = `Rush ${title}`
        }
    }
    
    if (!prefix) {
        return title;
    } else {
        return `${prefix} ${title}`;
    }
}


export function formatNumberForMetric(metric: string, value: number): string {
    const cleanedMetric = metric.replace("_def","").replace("_off","").replace("net_","").replace("off_","").replace("def_","").replace("_margin","").replace("_pass","").replace("_rush","").replace("pass_","").replace("rush_","")
    
    switch (cleanedMetric) {
        case "net_adj_epa":
        case "adj_epa": 
        case "strength_faced":
        case "EPAplay": 
        case "EPAdropback":
        case "EPArush":
        case "yardsplay": 
        case "yardsdropback":
        case "yardsrush":
        case "lineyards":
        case "line_yards":
        case "nonExplosiveEpaPerPlay":
        case "early_down_EPA":
        case "third_down_distance":
            return `${roundNumber(value, 2, 2)}`;
        case "success": 
        case "havoc":
        case "explosive":
        case "play_stuffed":
        case "opportunity_run":
        case "opportunity_rate":
        case "late_down_success":
            return `${roundNumber((100.0 * value), 2, 0)}%`
        default:
            return `${roundNumber(value, 2, 2)}`;
    }
}

// bad for an offense when high, so good for a defense when high (turnovers_def are takeaways)
const OFFENSE_WANTS_LOW = ["havoc", "play_stuffed", "third_down_distance", "turnovers"];

/** `wantsLow` ('metric-registry', F13): chartBuilder.ts passes the registry's lower-is-better bases, which add
 *  start_position (producers rank it ascending; the list above sorts and flips it as higher-is-better). */
export function shouldInvertSortForMetric(category: string, metric: string, wantsLow: readonly string[] = OFFENSE_WANTS_LOW): boolean {
    // opponents MISSING field goals is the lucky outcome, so the lowest opp FG% leads
    if (metric == "luck_opp_fg_pct_def") return true;
    // fewer opponent series converted is the better defense
    if (metric == "series_conv_def") return true;
    // the college Fourth Downs board: less win probability left on the field leads
    if (metric == "fourth_wp_left" || metric == "fourth_wp_left_per_decision") return true;
    // the 'cfb-drive-efficiency' board follows the producers' ranks: less allowed leads, and so do the
    // stingiest defenses faced (the lowest def_strength_faced is the toughest schedule, rank 1)
    if (category == "drive-efficiency") return ["fei_def", "pts_per_drive_def", "def_strength_faced"].includes(metric);
    // every 'cfb-defense-vs-position' column is what a defense allowed, so the least allowed leads
    if (category == "position-defense") return true;
    // the 'turnover-luck' boards (college and NFL): fewer giveaways (actual or expected) lead; takeaways, margins and luck lead high
    if (category == "turnover-luck") return ["turnovers_off", "expected_turnovers_off"].includes(metric);
    // the stat with its side and _pass/_rush split taken off: havoc_def_pass -> havoc, def
    const [, stat, side] = metric.match(/^(.*?)(?:_(off|def)(?:_pass|_rush)?)?$/)!;
    const exception = (s: string) => wantsLow.includes(stat) && (side === undefined || side === s);
    // the NFL 'situational' board mixes sides: a defense column flips unless its stat wants to be high for the defense
    if (category == "situational") return side === "def" ? !exception("def") : exception("off");
    return (category == "defensive" && !exception("def")) || (category == "offensive" && exception("off"))
}

// volume and style columns: more is neither better nor worse
const NO_BETTER_SIDE = /^(passrate|rushrate|plays|playsgame|drives|drivesgame|playsdrive)_|_strength_faced$/;

/** False for a style or volume column (pass rate, plays, drives, strength faced), which has no better side to sort or flip toward. */
export function metricHasBetterSide(metric: string): boolean {
    return !NO_BETTER_SIDE.test(metric);
}

export function generateCategoryForMetric(metric: string): string {
    return (metric.includes("_margin") || metric.startsWith("net_")) ? "Differential" : ((metric.includes("_off") || metric.includes("off_")) ? "Offensive" : "Defensive");
}

export function modifyMetricForCategory(category: string, metric: string, league?: string) {
    // a metric the category does not carry sorts by its first column: an NFL-only
    // category (tendencies / fourth-downs / luck) shares no column with the cfb grid
    // (the leaderboard showed N/A ranks when the default net_adj_epa carried over), and
    // Net Statistics has no pass/rush split or havoc (EPAplay_off_pass -> EPAplay_margin_pass
    // left Metric History charting a metric its dropdown did not list, #330). Its first RANKED column: the
    // deserved-wins board leads with Wins, which has no producer rank and so can never be the sort (CFBE-5g)
    // the league's own columns: a college board on an NFL slug has its own, and the NFL drive board has no fei_* (constants.ts teamBoardColumns)
    const own = teamBoardColumns(category, league);
    const mapped = mapMetricToCategory(category, metric);
    if (!own || mapped in own) return mapped;
    const keys = Object.keys(own);
    return keys.find((k) => !SDV_TEAM_UNRANKED_COLUMNS.includes(k)) ?? keys[0];
}

function mapMetricToCategory(category: string, metric: string) {
    if (category == "offensive" && ["adj_def_epa", "net_adj_epa"].includes(metric)) {
        return "adj_off_epa"
    } else if (category == "defensive" && ["adj_off_epa", "net_adj_epa"].includes(metric)) {
        return "adj_def_epa"
    } else if (category == "differential" && ["adj_off_epa", "adj_def_epa"].includes(metric)) {
        return "net_adj_epa"
    } else if (category == "offensive" && (metric.includes("_def") || metric.includes("_margin"))) {
        return metric.replace("_def", "_off").replace("_margin", "_off")
    } else if (category == "defensive" && (metric.includes("_off") || metric.includes("_margin"))) {
        return metric.replace("_off", "_def").replace("_margin", "_def")
    } else if (category == "differential" && (metric.includes("_off") || metric.includes("_def"))) {
        return metric.replace("_off", "_margin").replace("_def", "_margin")
    }
    return metric;
}

export function generateSubCategoryForMetric(metric: string): string {
    if (metric.includes("passrate_")) {
        return "Passing"
    }
    if (metric.includes("rushrate_") || metric.includes("play_stuffed") || metric.includes("opportunity_rate") || metric.includes("opportunity_run") || ["line_yards", "lineyards", "opportunity_rate", "opportunity_run"].includes(metric)) {
        return "Rushing"
    }

    if (metric.includes("_pass")) {
        return "Passing"
    }

    if (metric.includes("_rush")) {
        return "Rushing"
    }

    return "Other"
}

export function isEventFavorite(favorites: { teams?: (string | number)[], games?: (string | number)[] }, g: ESPNScheduleEvent | ESPNCompetition): boolean {
    if ((favorites.games || []).includes(g.id)) {
        return true;
    }

    const ids = Object.keys(g).includes("competitions") ? (g as ESPNScheduleEvent).competitions.flatMap(c => c.competitors.map(p => p.id)) : (g as ESPNCompetition).competitors.map(p => p.id)
    const idSet = new Set(ids)
    if (idSet.intersection(new Set((favorites.teams || []))).size > 0) {
        return true
    }
    
    return false
}

export function isTeamFavorite(favorites?: { teams?: (string | number)[], games?: (string | number)[] }, tId?: string | number): boolean {
    if (!favorites) {
        return false;
    }

    if (!tId) {
        return false;
    }

    if ((favorites.teams || []).includes(tId)) {
        return true;
    }
    
    return false
}

// The standard normal CDF by the five-term polynomial approximation in t = 1 / (1 + 0.2316419 |z|).
export function calculateNormCdf(x: number, mean: number, sd: number): number {
    const z = (x - mean) / sd
    const T = 1 / (1+.2316419 * Math.abs(z));
	const D = .3989423 * Math.exp(-z*z/2);
	const Prob = D * T * (.3193815 + T * (-.3565638 + T * (1.781478 + T * (-1.821256 + T * 1.330274))));
	return (z > 0) ? (1 - Prob) : Prob;
}

export async function safeCachePut(cache: KVNamespace, key: string, value: string | ArrayBuffer, ttl: number,
                                   metadata?: Record<string, unknown>): Promise<void> {
    try {
        await cache.put(key, value, { expirationTtl: ttl, metadata })
    } catch (e: any) {
        console.error(`ERROR while writing to KV with key ${key}: ${e}, ${e.stack}`)
    }
}

export function cleanScore(score: { displayValue: string } | string): number {
    return (typeof(score) == 'object') ? parseInt(score.displayValue) : parseInt(score)
}

export function isChampionshipEvent(gameNote: string): boolean {
    return (
        gameNote.includes("CFP")
        || gameNote.includes("College Football Playoff")
        || gameNote.includes("National Championship")
        || gameNote.includes("FCS Championship")
        || gameNote.includes("Celebration Bowl") // HBCU National Championship
        || gameNote.includes("Division II Championship")
        || gameNote.includes("Division III Championship")
    );
}

export type NflPlayoffBorder = 'afc' | 'nfc' | 'championship';

// N7 ('nfl-playoff-borders'): an NFL postseason game's outline, read from its ESPN note: 'championship' (gold) for the
// AFC/NFC title games and the Super Bowl, else the conference the note names. ESPN's notes change case by era: 2021 on
// "AFC Wild Card Playoffs", "NFC Championship", "Super Bowl LX", "Pro Bowl Games"; through 2019 "AFC WILD CARD
// PLAYOFFS", "AFC CHAMPIONSHIP", "PRO BOWL" (2020 mixes the two; fixtures/README.md), so the match ignores case. A game
// whose note names no conference gets no outline: the Pro Bowl, a 2002 playoff game (only that Super Bowl has a note)
// and a placeholder before ESPN sets the matchups ("Wild Card Playoffs"). A regular-season or preseason game gets none.
export function nflPlayoffBorder(season: { type?: number } | undefined, gameNote: string): NflPlayoffBorder | null {
    if (season?.type !== 3) return null;
    if (/\b(super bowl|championship)\b/i.test(gameNote)) return 'championship';
    if (/\bafc\b/i.test(gameNote)) return 'afc';
    if (/\bnfc\b/i.test(gameNote)) return 'nfc';
    return null;
}



/**
 * `conferences`: a league's own conference list (MBB's scoreboard groups); without it the football group list and its
 * independents, as CFB, NFL, NBA and WNBA cards have always read.
 */
export function getRecordString(competitor: ESPNCompetitor, conferences?: readonly { id: string; label: string }[]): string {
    if (!competitor.records) {
        return '';
    }
    const records = competitor.records || [];
    const overallStuff = records.filter(item => item.type == "total")[0];
    const overall = overallStuff?.summary || "0-0"
    
    let base = '';
    if (overall) {
        base += `${overall}`
    }

    const confStuff = records.filter(item => item.type == "vsconf")[0];
    const confRec = confStuff?.summary || "0-0"

    const indyConfs = conferences ? [] : [18, 35, 80, 81];
    const confId = parseInt(competitor.team.conferenceId);
    // const conf = CONFERENCE_MAP[confId];
    const confName = conferences ? conferences.find((c) => c.id === String(confId))?.label : GLOBAL_GROUP_LIST.find((p) => p.id == confId)?.name;
    if (confStuff && confName && !indyConfs.includes(confId)) {
        base += `, ${confRec} ${confName}`
    } else if (confName) {
        base += ` ${confName}`
    }
    return `<span class="small text-muted h6">${base}</span>`;
}

export function generateMarginalString(input: number | undefined | null, power10: number, fixed: number): string {
    if (!input && input != 0) {
        return "N/A";
    }

    if (input >= 0) {
        return `+${roundNumber(input, power10, fixed)}`;
    } else {
        return roundNumber(input, power10, fixed);
    }
}

/** A rank column's ties: each shared rank -> the best place its entries hold, the number "T-" prints. */
export type Ties = ReadonlyMap<number, number>;

/**
 * The ties of one rank column, read from the ranks it holds more than once: a single rank cannot say it is shared.
 * Missing and non-numeric entries are skipped. Two producer conventions:
 * - `min` (the college team summaries since cfbfastR-cfb-data #219): two teams tied for sixth are both 6, the next is 8;
 * - averaged (the basketball tables, the site's averageRanks boards, the college releases until their reprocess), told by
 *   any x.5 in the column: places 8-10 are all 9 and places 8-11 all 9.5, and both read "T-8".
 *
 * A tie counts only where the column proves its place, so a marker is never wrong: exactly `place - 1` entries rank better
 * and, for `min`, the next rank leaves room for every entry of the tie. A filtered or capped read that is missing someone
 * ranked better and an averaged column with no x.5 stay unmarked. Rows must be one per ranked entry: copies of a row are
 * caught where the next rank follows at once (1, 2, 2, 3), not at the column's end.
 *
 * undefined for the NFL, whose pages print a rank as they always have (owner 2026-12-15: "CFB and basketball").
 */
export function tiedRanks(ranks: Iterable<unknown>, league: League | undefined): Ties | undefined {
    if (league === 'nfl') return undefined;
    const tied = new Map<number, number>();
    const sorted = [...ranks].map(numberOrNull).filter((n) => n !== null).toSorted((a, b) => a - b);
    const averaged = sorted.some((n) => !Number.isInteger(n));
    for (let start = 0, end = 0; start < sorted.length; start = end) {
        while (end < sorted.length && sorted[end] === sorted[start]) end++;
        const size = end - start;
        const place = start + 1;
        const proven = averaged
            ? sorted[start] === place + (size - 1) / 2
            : sorted[start] === place && (end === sorted.length || sorted[end] > end);
        if (size > 1 && proven) tied.set(sorted[start], place);
    }
    return tied;
}

/** Per rank column, the column's tiedRanks over `rows`: what a view hands formatRank as `ties`. */
export type RankTies = Record<string, Ties | undefined>;
export function rankTies(rows: readonly object[], columns: readonly string[], league: League | undefined): RankTies {
    return Object.fromEntries(columns.map((c) => [c, tiedRanks(rows.map((r) => (r as Record<string, unknown> | null)?.[c]), league)]));
}

/**
 * `ties` for the ranks of `row`, when `row` and the pool `ties` was read from are two separately cached reads: only the
 * metrics whose value and rank agree with `poolRow`, the same entry in the pool. A different season, or no pool row: none.
 */
export function tiesOfRow(row: object | null | undefined, poolRow: object | null | undefined, metrics: readonly string[], ties: RankTies): RankTies {
    const a = row as Record<string, unknown> | null | undefined;
    const b = poolRow as Record<string, unknown> | null | undefined;
    if (!a || !b) return {};
    const same = (k: string) => numberOrNull(a[k]) !== null && numberOrNull(a[k]) === numberOrNull(b[k]);
    if (!same('season')) return {};
    return Object.fromEntries(metrics.filter((m) => same(m) && same(`${m}_rank`)).map((m) => [`${m}_rank`, ties[`${m}_rank`]]));
}

/**
 * A rank as a page prints it: "6", or "T-6" for a tie. A view that has the rank's whole column passes its `ties`
 * (tiedRanks): a rank in it reads "T-<best place>" and one the column does not prove is plain, an x.5 too (four entries
 * at places 8-11 are all 9.5, so its floor can be the wrong place). Without `ties` (a view with only one row, and the
 * NFL) an averaged x.5 marks itself, as before: 6.5 reads "T-6".
 */
export function formatRank(rank: number | undefined | null, ties?: Ties | null) {
    if (!rank && rank != 0) {
        return "N/A"
    }

    const place = ties?.get(Number(rank));
    if (place !== undefined) return `T-${place}`;

    let tied = !ties && (String(rank)?.includes(".5") || false)
    let rankString = ""
    if (rank && tied) {
        rankString = `T-${roundNumber(Math.floor(rank), 2, 0)}`;
    } else if (rank) {
        rankString = `${roundNumber(Math.floor(rank), 2, 0)}`
    } else {
        rankString = "N/A"
    }
    return rankString
}

/** "1st", "22nd", "94th" -- for a percentile, which `formatRank` deliberately does not suffix. */
export function ordinal(n: number): string {
    const rem100 = Math.abs(n) % 100;
    const rem10 = rem100 % 10;
    const suffix = rem100 >= 11 && rem100 <= 13 ? "th"
        : rem10 === 1 ? "st" : rem10 === 2 ? "nd" : rem10 === 3 ? "rd" : "th";
    return `${n}${suffix}`;
}

export function produceTeamLogoLink(team?: { team_id: string | number, school: string, season?: string | number } | null, headerType: string = "h4", showNickname: boolean = false, imgSize: string = "35px", league: League = 'cfb'): string {
    if (!team) {
        return `<${headerType} class="d-inline"><a href="${leaguePath(league, "/teams")}"><img class="img-fluid" width="${imgSize}" src="/assets/img/favicon.svg" alt="unknown team"/></a> Unknown Team</${headerType}>`
    }
    const teamLink = leaguePath(league, (team.season) ? `/year/${team.season}/team/${team.team_id}` : `/team/${team.team_id}`)
    return `<${headerType} class="d-inline"><a href="${teamLink}"><img class="img-fluid team-logo-${team.team_id}" width="${imgSize}" src="${teamLogoUrl(league, team.team_id, false)}" alt="ESPN team id ${team.team_id}"/></a>${showNickname ? (" " + cleanField(team, "school")) : ""}</${headerType}>`
}

export function capitalizeFirstLetter(val: string): string {
    return String(val).charAt(0).toUpperCase() + String(val).slice(1);
}

export function deduplicateByKey(array: any[], key: string): any[] {
    var seen: Record<any, boolean> = {};
    return array.filter(function(item) {
        const val = item[key]
        return seen.hasOwnProperty(val) ? false : (seen[val] = true);
    });
}

export function countRegexMatches(str: string, pattern: RegExp): number {
    if (!str) {
        return 0;
    }
    return (str.match(pattern) || []).length
}

/** A JSON body as a Response: `Content-Type: application/json` plus whatever headers the caller adds. */
export function jsonResponse(body: unknown, headers: Record<string, string> = {}, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
