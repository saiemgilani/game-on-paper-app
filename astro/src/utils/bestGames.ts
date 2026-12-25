// The pure steps of /<league>/best-games (BB-G29): join the season's game_excitement rows to its schedule, filter by
// day range and team, order by GEI. No number is computed here: the GEI, lead changes, swing and season rank are sdv-py's.
import type { BestGameScheduleRow, GameExcitementRow } from '../resources/bestGames';
import type { GroupRow, TeamGroupRow } from '../resources/nbaShots';
import { conferenceSlug, conferenceTeamIds, type ConferenceOption } from '../basketball/dashboards';

/** The board's length: a season's top games, not its whole table. A team's own games are never cut (ACC-2026-0406). */
export const BOARD_SIZE = 50;

export interface BestGameTeam { id: string; name: string; abbr: string; score: number | null }

export interface BestGame {
    gameId: string;
    /** YYYY-MM-DD */
    date: string;
    postseason: boolean;
    note: string | null;
    home: BestGameTeam;
    away: BestGameTeam;
    gei: number;
    leadChanges: number | null;
    maxSwingPts: number | null;
    rank: number | null;
    n: number | null;
}

export interface BestGamesFilter {
    /** YYYY-MM-DD, inclusive; null for open */
    from: string | null;
    to: string | null;
    /** an ESPN team id; null for every team */
    team: string | null;
    /** college: a conference's slug, or POWER; absent for every conference */
    conference?: string;
}

/** Ids are bigint in one schema and integer in another: one string form at the join, never a float's "123.0". */
const idOf = (v: unknown): string | null => (v == null || v === '' ? null : String(Math.trunc(Number(v))));

const team = (r: BestGameScheduleRow, side: 'home' | 'away'): BestGameTeam => {
    const name = r[`${side}_display_name`] ?? '';
    return { id: idOf(r[`${side}_id`]) ?? '', name, abbr: r[`${side}_abbreviation`] ?? name, score: r[`${side}_score`] };
};

/** Completed, ranked games that have a schedule row (a game the schedule lacks has no day or teams to show), by GEI. */
export function joinBestGames(excitement: GameExcitementRow[], schedule: BestGameScheduleRow[]): BestGame[] {
    const byId = new Map(schedule.map((r) => [idOf(r.id), r]));
    const out: BestGame[] = [];
    for (const e of excitement) {
        if (e.completed !== true || e.gei == null) continue;
        const s = byId.get(idOf(e.game_id));
        if (!s?.game_date) continue;
        out.push({
            gameId: idOf(e.game_id)!, date: String(s.game_date).slice(0, 10), postseason: Number(s.season_type) === 3,
            note: s.notes_headline || null, home: team(s, 'home'), away: team(s, 'away'),
            gei: e.gei, leadChanges: e.lead_changes, maxSwingPts: e.max_swing_pts, rank: e.gei_rank, n: e.gei_n,
        });
    }
    // the producer's rank shares ties; the later game breaks them so the order is stable across reads
    return out.sort((a, b) => b.gei - a.gei || b.date.localeCompare(a.date) || a.gameId.localeCompare(b.gameId));
}

export const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/**
 * The games in the day range (inclusive) that the team played, in board order. `conferenceTeams` keeps the games with at
 * least one of its teams, so a conference's games against anyone count, not only its league games.
 */
export function filterBestGames(games: BestGame[], f: BestGamesFilter, conferenceTeams?: ReadonlySet<string>): BestGame[] {
    return games.filter((g) => (!f.from || g.date >= f.from) && (!f.to || g.date <= f.to) && (!f.team || g.home.id === f.team || g.away.id === f.team)
        && (!conferenceTeams || conferenceTeams.has(g.home.id) || conferenceTeams.has(g.away.id)));
}

/** The football boards' orders. */
export const BOARD_SORTS = { gei: 'Best games', swing: 'Biggest swings', leads: 'Most lead changes' } as const;
export type BoardSort = keyof typeof BOARD_SORTS;
/**
 * A swing over 50 points in a game whose leader on the scoreboard never changed is real when the game ended within one score: a last-second
 * kick missed or made. When it ended by more, the play itself is wrong (UConn and Temple, 2004; extra points and onside kicks). Checked on the
 * plays of all 25,320 games from 2002 to 2026: 70 games go, none of them real.
 */
const falseSwing = (g: BestGame) => (g.maxSwingPts ?? 0) > 50 && g.leadChanges === 0 && Math.abs((g.home.score ?? 0) - (g.away.score ?? 0)) > 8;
/** The games in another order, the better game first on a tie. One without the number, or with a false swing, is left out. */
export function sortBestGames(games: BestGame[], by: BoardSort): BestGame[] {
    if (by === 'gei') return games;
    const of = (g: BestGame) => (by === 'swing' ? g.maxSwingPts : g.leadChanges);
    return games.filter((g) => of(g) !== null && !(by === 'swing' && falseSwing(g))).sort((a, b) => of(b)! - of(a)! || b.gei - a.gei);
}

/** The conference select's value for every power conference at once (no conference has this slug). */
export const POWER = 'power';
const POWER_CONFERENCES = ['acc', 'big-12', 'big-east', 'big-ten', 'sec'];
/** The Pac-12 was the sixth through 2023-24, when ten of its teams left; the league that plays from 2026-27 is not one. */
const PAC12_LAST_POWER_SEASON = 2024;
/** The slugs of the season's (END year) college basketball power conferences. */
export const powerConferences = (season: number): string[] => (season <= PAC12_LAST_POWER_SEASON ? [...POWER_CONFERENCES, 'pac-12'] : POWER_CONFERENCES);

/** The season's conferences for the board, from the reference rows (resources/nbaShots.ts retrieveConferenceRows). */
export interface BoardConferences {
    /** the power conferences together (when the season's rows have them all and one has played), then each conference A to Z */
    options: ConferenceOption[];
    /** the power conferences' names A to Z, played yet or not; empty when they are not offered together */
    powerNames: string[];
    /** an option's ESPN team ids, in the games' string form */
    teamsOf: (slug: string) => ReadonlySet<string>;
}

/** The conferences with a team in the season's games (a conference that played none, the 2021 Ivy League, is not offered). */
export function boardConferences(games: BestGame[], rows: { teams: TeamGroupRow[]; groups: GroupRow[] }, season: number): BoardConferences {
    const played = new Set(games.flatMap((g) => [g.home.id, g.away.id]));
    const names = new Map(rows.groups.map((g) => [conferenceSlug(g.group_id), g.short_name]));
    const slugs = [...new Set(rows.teams.filter((r) => played.has(String(r.team_id))).map((r) => conferenceSlug(r.conference_id)))];
    const options = slugs.map((slug) => ({ slug, label: names.get(slug) ?? slug })).sort((a, b) => a.label.localeCompare(b.label));
    const power = powerConferences(season);
    // by membership: early in a season one of them may have no ranked game yet
    const members = new Set(rows.teams.map((r) => conferenceSlug(r.conference_id)));
    const hasPower = power.every((s) => members.has(s)) && power.some((s) => slugs.includes(s));
    if (hasPower) options.unshift({ slug: POWER, label: `Power ${power.length}` });
    return {
        options,
        powerNames: hasPower ? power.map((s) => names.get(s) ?? s).sort((a, b) => a.localeCompare(b)) : [],
        teamsOf: (slug) => new Set((slug === POWER ? power : [slug]).flatMap((s) => [...conferenceTeamIds(rows.teams, s)].map(String))),
    };
}

/** Every team that played a ranked game, by name: the team select's options. */
export function teamOptions(games: BestGame[]): { id: string; name: string }[] {
    const m = new Map<string, string>();
    for (const g of games) for (const t of [g.home, g.away]) if (t.id && !m.has(t.id)) m.set(t.id, t.name || t.abbr);
    return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}
