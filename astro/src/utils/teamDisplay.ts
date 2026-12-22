import { MEME_LIST } from './constants';
import { recordOrNull } from './record';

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

export function cleanField(team: unknown, field: string): string {
    const row = recordOrNull(team);
    if (!row) return '';
    const value = row[field];
    if (typeof value !== 'string') return '';
    return [row.pos_team_id, row.team_id, row.teamId, row.id].some(isMemeTeam) ? value.toLocaleLowerCase() : value;
}

export function cleanAbbreviation(team: unknown): string {
    return cleanField(team, "abbreviation")
}

export function cleanName(team: unknown): string {
    return cleanField(team, "name")
}

export function cleanLocation(team: unknown): string {
    return cleanField(team, "location")
}

/**
 * A football team as a page <title> names it: "Georgia Football", and an NFL team by its full name ("New York Giants"),
 * since two teams share New York and two share Los Angeles.
 */
export function teamTitleName(team: unknown, league: string): string {
    if (league !== 'nfl') return `${cleanLocation(team)} Football`
    return cleanField(team, "displayName") || `${cleanLocation(team)} ${cleanName(team)}`.trim()
}

export function cleanNickname(team: unknown): string {
    return cleanField(team, "nickname")
}
