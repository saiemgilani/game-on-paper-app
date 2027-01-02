/**
 * One group of a team's players, each kept on or off the floor ('bball-lineup-grid', ACC-2026-0463), and its address: ?team=&season=&players=<up to
 * five ids, comma>&with=<1 on, 0 off, one digit a player, in the same order; left out when all are on>. The lineup finder reads it as it is. The
 * team page's lineup shot chart has its own names for the same thing (?p=&s=, in pairs), so the two links here are the way from one to the other.
 */
import { LINEUP_SHOTS_FIRST_SEASON, type LineupFilter } from '../nba/lineupShots';
import { basketballPath, teamHref } from '../nba/hrefs';
import type { BasketballLeague } from './league';
import { MAX_PICKS } from './lineupFinder';

export interface LineupGroup { players: string[]; /** '1' on the floor, '0' off, in the players' order */ bits: string }

/** The group an address asks for: everyone on, unless ?with= has a digit for each. */
export const readGroup = (players: readonly string[], asked: string | null): LineupGroup =>
    ({ players: [...players], bits: asked?.length === players.length && /^[01]+$/.test(asked) ? asked : '1'.repeat(players.length) });

/** ?with= for a group: nothing when everyone is on. */
export const groupWith = ({ bits }: LineupGroup): string => (bits.includes('0') ? bits : '');

/** A tap on a player: in the group and on the floor, then off it, then out of the group. null: the group is full. */
export function tapPlayer({ players, bits }: LineupGroup, id: string): LineupGroup | null {
    const i = players.indexOf(id);
    if (i < 0) return players.length < MAX_PICKS ? { players: [...players, id], bits: `${bits}1` } : null;
    if (bits[i] === '1') return { players: [...players], bits: `${bits.slice(0, i)}0${bits.slice(i + 1)}` };
    return { players: players.filter((_, j) => j !== i), bits: bits.slice(0, i) + bits.slice(i + 1) };
}

/** "Tatum and Brown on the floor, White off it". */
export function groupText({ players, bits }: LineupGroup, name: (id: string) => string): string {
    const list = (bit: string) => new Intl.ListFormat('en').format(players.filter((_, i) => bits[i] === bit).map(name));
    const on = list('1'), off = list('0');
    return [on && `${on} on the floor`, off && (on ? `${off} off it` : `${off} off the floor`)].filter(Boolean).join(', ');
}

export const finderGroupHref = (league: BasketballLeague, team: number, season: number, group: LineupGroup): string => {
    const bits = groupWith(group);
    return `${basketballPath(league, '/lineups/find')}?team=${team}&season=${season}&players=${group.players.map(encodeURIComponent).join(',')}${bits && `&with=${bits}`}`;
};

/** The team page's shot chart for the group; null for a season the chart does not have. */
export function shotGroupHref(league: BasketballLeague, team: number, season: number, { players, bits }: LineupGroup): string | null {
    if (season < LINEUP_SHOTS_FIRST_SEASON[league]) return null;
    const q = new URLSearchParams([['season', String(season)], ...players.flatMap((id, i) => [['p', id], ['s', bits[i] === '1' ? 'on' : 'off']])]);
    return `${teamHref(team, `?${q}`, league)}#lineup-shots`;
}

export const groupOfFilters = (filters: readonly LineupFilter[]): LineupGroup => ({ players: filters.map((f) => f.id), bits: filters.map((f) => (f.on ? '1' : '0')).join('') });
