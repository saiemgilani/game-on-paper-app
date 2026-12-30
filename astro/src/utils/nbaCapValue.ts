/**
 * Salary beside value on the NBA cap sheet ('nba-cap-value', ACC-2026-0474): what a player's wins would cost at the season's
 * league rate. A league's payroll buys all of its wins above replacement, so a player is worth his share of the league's WAR
 * times the league's payroll. Both ends come from public numbers (`player_war` and the salary cap), never from the salaries
 * in the private file, so the column gives none of them away.
 *
 * The two constants were measured on the full seasons 2023-24 to 2025-26, 94% or more of the contracts having a salary:
 * - LEAGUE_PAYROLL_CAPS: the 30 teams' salaries came to 34.1, 36.0 and 34.5 salary caps. This season's own payroll is not
 *   used: the file has no current salary for a third of the players, so its sum would run low.
 * - SEASON_WAR: the league's `player_war` total was 762, 765 and 771 (767 the season before).
 * Together a win costs about 4.6% of the cap: $6.1M, $6.6M and $6.9M in those seasons by the salaries themselves. Teams' summed
 * WAR went with their real wins at 0.97 to 0.98 in the same seasons.
 */
import { capSeasonLabel, type CapSheet } from './nbaCap';
import { numberOrNull } from './misc';

export const LEAGUE_PAYROLL_CAPS = 34.9;
export const SEASON_WAR = 766;
/** A quarter of a season's WAR: before it, a hot fortnight reads as a star's salary, so the last season stands in. */
export const MIN_LEAGUE_WAR = SEASON_WAR / 4;
/** The league's total this close to a full season's is a finished one, so nothing is "on pace". */
const FULL_SEASON_SHARE = 0.97;

export interface WarRow { player_id: number | string | null; war: number | string | null }
export interface CapIdPair { espn_athlete_id: number | string | null; nba_player_id: number | string | null }
/** Two seasons' WAR rows (the last one's only when this one is too young) and the ids of each season read. */
export interface CapValueReads { war: WarRow[]; priorWar: WarRow[] | null; ids: CapIdPair[]; priorIds?: CapIdPair[] }

export interface PlayerValue { /** dollars at this season's rate */ worth: number; /** wins above replacement over a full season */ wins: number }
export interface CapValue {
    /** the season the wins are from: this one, or the last while this one is young */
    season: number; seasonLabel: string; /** this season, not finished: the wins are a full-season pace */ onPace: boolean;
    perWin: number; byAthlete: Map<number, PlayerValue>; /** one value per NBA player, even with multiple ESPN aliases; null with none */ total: PlayerValue | null;
}

type RawWarRow = { player_id?: unknown; war?: unknown };
const leagueWar = (rows: readonly RawWarRow[]): number => rows.reduce((sum, r) => sum + (numberOrNull(r.war) ?? 0), 0);

// IDs arrive as integers or decimal text. Number() alone would also
// accept a hexadecimal literal or an exponent as another athlete's ID.
function athleteId(raw: unknown) {
    if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw))) return null;
    const id = Number(raw);
    return id > 0 && Number.isSafeInteger(id) ? id : null;
}

/** A season the league's total can be taken from: every row with a WAR, no player twice. A gap or a repeat would move everyone's worth. */
export const wholeSeason = (rows: readonly RawWarRow[]): boolean =>
    rows.every(r => athleteId(r.player_id) !== null && numberOrNull(r.war) !== null)
    && new Set(rows.map(r => Number(r.player_id))).size === rows.length && Number.isFinite(leagueWar(rows));

/** Whether the season has too little WAR to go by yet, so the last one is read. */
export const tooEarly = (rows: readonly WarRow[]): boolean => leagueWar(rows) < MIN_LEAGUE_WAR;

/** The sheet still has what the column stands beside: a season, its cap and the salaries (an admin-only one takes it away). */
export const capValueAllowed = (sheet: CapSheet): boolean => Number.isInteger(sheet.season)
    && (numberOrNull(sheet.cap_lines?.salary_cap) ?? 0) > 0
    && (sheet.team.players ?? []).some((p) => Array.isArray(p.salary_by_season));

// An ESPN id with competing NBA ids in a single season is unresolved.
// Retain the null entry so a stale prior link cannot fill in the conflict.
function seasonIds(rows: CapIdPair[]) {
    const ids = new Map<number, number | null>();
    for (const r of rows) {
        const espn = athleteId(r.espn_athlete_id), nba = athleteId(r.nba_player_id);
        if (espn === null || r.nba_player_id === null) continue;
        // A malformed positive link is not a missing row. It cannot
        // authorize this year's valuation or revive an older link.
        ids.set(espn, ids.has(espn) && ids.get(espn) !== nba ? null : nba);
    }
    return ids;
}

/** The column's numbers for one team; null when neither season has enough WAR or the sheet may not carry it. */
export function capValue(sheet: CapSheet, reads: CapValueReads): CapValue | null {
    if (!capValueAllowed(sheet) || !wholeSeason(reads.war)) return null;
    const early = tooEarly(reads.war);
    const rows = early ? reads.priorWar ?? [] : reads.war;
    if ((early && !wholeSeason(rows)) || tooEarly(rows)) return null;
    const league = leagueWar(rows);
    const cap = numberOrNull(sheet.cap_lines!.salary_cap)!;
    const perWin = LEAGUE_PAYROLL_CAPS * cap / SEASON_WAR;
    const warOf = new Map(rows.flatMap((r) => {
        const id = numberOrNull(r.player_id), war = numberOrNull(r.war);
        return id === null || war === null ? [] : [[id, war] as const];
    }));
    const statsId = seasonIds(reads.ids);
    if (early && reads.priorIds) {
        for (const [espn, nba] of seasonIds(reads.priorIds)) {
            if (!statsId.has(espn)) statsId.set(espn, nba);
        }
    }
    const byAthlete = new Map<number, PlayerValue>();
    // The two seasons' ESPN aliases can refer to one NBA player. Keep both lookups, sum his WAR only once.
    const byPlayer = new Map<number, PlayerValue>();
    for (const p of sheet.team.players ?? []) {
        const nba = statsId.get(p.espn_athlete_id);
        if (nba == null) continue;
        const war = warOf.get(nba);
        if (war === undefined) continue;
        const wins = war / league * SEASON_WAR;
        const value = { wins, worth: wins * perWin };
        byAthlete.set(p.espn_athlete_id, value);
        byPlayer.set(nba, value);
    }
    const all = [...byPlayer.values()];
    const total = all.length ? { wins: all.reduce((a, v) => a + v.wins, 0), worth: all.reduce((a, v) => a + v.worth, 0) } : null;
    const season = early ? sheet.season - 1 : sheet.season;
    return { season, seasonLabel: capSeasonLabel(season), onPace: !early && league < SEASON_WAR * FULL_SEASON_SHARE, perWin, byAthlete, total };
}

/** "$31.2M"; below zero "($3.1M)", as the sheet's other amounts. */
export function fmtMillions(v: number): string {
    const m = (Math.abs(v) / 1e6).toFixed(1);
    return v < 0 && m !== '0.0' ? `($${m}M)` : `$${m}M`;
}

/** "4.2 wins", "1.0 win"; a value that rounds to zero has no sign. */
export function fmtWins(v: number): string {
    const w = v.toFixed(1).replace(/^-0\.0$/, '0.0');
    return `${w} ${Math.abs(Number(w)) === 1 ? 'win' : 'wins'}`;
}
