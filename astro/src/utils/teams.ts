import teamsRaw from '../static/teams.json' with { type: 'json' };
import nflTeamsRaw from '../static/nfl_teams.json' with { type: 'json' };
import type { League } from './league';

export interface TeamIndex {
    team_id: number
    name: string
    /** the short form: nflverse's key for the NFL, the school abbreviation for CFB */
    abbr?: string
    seasons: number[]
}

/**
 * The team's abbreviation ("UGA", "LAC"), for the places a full school name is
 * too wide to fit -- a phone's season table, say (review on #267). Falls back
 * to the caller's own text when the index has no short form for the id.
 */
export function teamAbbr(league: League, teamId: string | number | null | undefined, fallback = ''): string {
    if (teamId === null || teamId === undefined || teamId === '') return fallback;
    const raw = league === 'nfl' ? nflTeamsRaw : teamsRaw;
    const hit = ((raw.teams ?? []) as TeamIndex[]).find((t) => String(t.team_id) === String(teamId));
    return hit?.abbr ?? fallback;
}

/** A college team's school name from the site's index ("Georgia Tech" for 59), or null for an id it does not hold. */
export function cfbSchoolName(teamId: string | number | null | undefined): string | null {
    return ((teamsRaw.teams ?? []) as TeamIndex[]).find((t) => String(t.team_id) === String(teamId))?.name ?? null;
}

/** An NFL team's name from the site's index ("Seattle Seahawks" for 26): the franchise's name now, whatever the season. */
export function nflTeamName(teamId: string | number | null | undefined): string | null {
    return ((nflTeamsRaw.teams ?? []) as TeamIndex[]).find((t) => String(t.team_id) === String(teamId))?.name ?? null;
}

/**
 * ESPN team id for an NFL abbreviation ("LAC" -> 24). The nflverse-backed
 * player game log names an opponent by abbreviation, but every team URL and
 * every `DarkModeLogos` rule is keyed on the ESPN id, so an unresolved
 * abbreviation means both a dead link and a light logo in dark mode.
 */
const NFL_ID_BY_ABBR: Record<string, number> = Object.fromEntries(
    ((nflTeamsRaw.teams ?? []) as TeamIndex[]).filter((t) => t.abbr).map((t) => [t.abbr as string, t.team_id]),
);

/**
 * nflverse spells four of the 32 differently from ESPN, plus the three relocated
 * franchises its historical rows still carry. Everything else matches, so this
 * stays a short alias list rather than a second team table.
 */
const NFLVERSE_ABBR_ALIASES: Record<string, string> = {
    LA: 'LAR', STL: 'LAR', WAS: 'WSH', OAK: 'LV', SD: 'LAC', SL: 'LAR',
};

export function nflTeamIdByAbbr(abbr: string | number | null | undefined): number | null {
    const key = String(abbr ?? '').toUpperCase();
    return NFL_ID_BY_ABBR[key] ?? NFL_ID_BY_ABBR[NFLVERSE_ABBR_ALIASES[key] ?? ''] ?? null;
}

/**
 * The other way: an ESPN NFL team id to the franchise's current nflverse key ("14" -> "LA", "28" -> "WAS"), the
 * team_id of the nfl-data tables keyed by abbreviation (ratings_weekly, every season under today's key: LA, LV and LAC
 * in 2010, 2016 and 2019, read 2026-12-12). Null for an id the index does not hold.
 */
export function nflverseTeamAbbr(teamId: string | number | null | undefined): string | null {
    const espn = teamAbbr('nfl', teamId);
    return espn ? ({ LAR: 'LA', WSH: 'WAS' } as Record<string, string>)[espn] ?? espn : null;
}

/**
 * CFB team id for a school NAME ("Georgia" -> 61). An NFL roster names a player's
 * college in words and nothing else, so this is the only way to ask whether that
 * school is on a meme list (review on #267).
 */
const CFB_ID_BY_NAME: Record<string, number> = Object.fromEntries(
    ((teamsRaw.teams ?? []) as TeamIndex[]).map((t) => [t.name.toLocaleLowerCase(), t.team_id]),
);

export function cfbTeamIdByName(name: string | null | undefined): number | null {
    const key = String(name ?? '').trim().toLocaleLowerCase();
    return key ? (CFB_ID_BY_NAME[key] ?? null) : null;
}

/** Team id for a league's team NAME, the lookup a game label ("Georgia @ LSU") needs. */
export function teamIdByName(league: League, name: string | null | undefined): number | null {
    if (league === 'cfb') return cfbTeamIdByName(name);
    const key = String(name ?? '').trim().toLocaleLowerCase();
    const hit = ((nflTeamsRaw.teams ?? []) as TeamIndex[]).find((t) => t.name.toLocaleLowerCase() === key);
    return hit?.team_id ?? null;
}

/**
 * ESPN team id for a league's abbreviation ("UGA" -> 61, "LAC" -> 24). The Data API's
 * player search row names his latest team by abbreviation only, and the meme list
 * needs the id.
 */
const CFB_ID_BY_ABBR: Record<string, number> = Object.fromEntries(
    ((teamsRaw.teams ?? []) as TeamIndex[]).filter((t) => t.abbr).map((t) => [(t.abbr as string).toUpperCase(), t.team_id]),
);

export function teamIdByAbbr(league: League, abbr: string | null | undefined): number | null {
    if (league === 'nfl') return nflTeamIdByAbbr(abbr);
    return CFB_ID_BY_ABBR[String(abbr ?? '').trim().toUpperCase()] ?? null;
}

/** Every team the site knows for a league, name-sorted. ESPN ids; cfb is the historical default. */
export function retrieveAllTeams(league: League = 'cfb'): TeamIndex[] {
    try {
        const raw = league === 'nfl' ? nflTeamsRaw : teamsRaw;
        const content = raw.teams as TeamIndex[]
        content.sort((a, b) => a.name.localeCompare(b.name));
        return content;
    } catch (err) {
        console.info(`error when loading team index: ${err}`)
        return [];
    }
}
