/**
 * The On/Off and WOWY section's pure steps (BB-G4): the WOWY player (?wowy=, whitelisted to the team's on/off players)
 * and that player's pairs, turned to read from his side. Nothing here aggregates: every number is the producer's row.
 */
import type { OnOffRow, Rating, WowyRow } from '../resources/onOff';
import { PRO_LEAGUES, type BasketballLeague } from './league';

/**
 * What the caption says of the On − off ranks (ACC-2026-0408): which of its ratings the producer ever ranks. From sdv-py
 * _common/rate_gates.py ON_OFF_MIN_N, whose On − off gate counts the thinner of the on and off samples. Of a team's ~8,000 NBA
 * possessions each way a season, ORtg needs 2,500 both with and without the player, DRtg 4,000 and Net 7,300 counting both
 * ends, so only a player on the floor for about half of them; the WNBA ranks ORtg alone (780); college none.
 */
const DIFF_RANKED: Record<BasketballLeague, string> = {
    nba: 'On − off needs a large sample both with and without the player: DRtg and Net are ranked for few players',
    wnba: 'On − off is ranked for ORtg only: a WNBA season is too short to rank it for DRtg or Net',
    mbb: 'On − off is never ranked: a college season is too short',
    wbb: 'On − off is never ranked: a college season is too short',
};
/** The On/Off table's caption, the team page's and the player page's: `who` is ranked ("the player", or the name). The off side has no rank anywhere. */
export const onOffCaption = (league: BasketballLeague, who: string): string =>
    `Per 100 possessions. Shaded by league percentile where ${who} is ranked (on the floor${PRO_LEAGUES.includes(league) ? ' and On − off' : ''}); a plain rating there has too few possessions to rank or is near the middle. ${DIFF_RANKED[league]}.`;

/**
 * What on and off count, the team page's note and the player page's. The pros' off side is the player's time with the team
 * (sdv-py player_on_off `tenure=True`, #1218 and #1240; every season rebuilt 2026-11-19), college's the team's whole season.
 * `source` is the league's stats site, whose off side is its roster dates (null for college).
 */
export const onOffNote = (league: BasketballLeague, who: string, source: string | null, teamGames?: string): string =>
    `On is the team with ${who} on the floor; off is ` + (PRO_LEAGUES.includes(league)
        ? `the rest of the team's minutes in the player's time with it, from the first game played or listed for to the last: the games missed in between count, the team's games before the player joined or after the player left don't.${source ? ` ${source} goes by its own roster dates, so its numbers can differ from these.` : ''}`
        : `the rest of the team's season: ${teamGames ? `all ${teamGames}` : 'every one'} of its games, including any before the player joined or after the player left, and the games the player missed. So on plus off is always the team's whole season.`);

/** One split of a pair: the team's minutes and net rating in it. */
interface WowySide {
    minutes: number;
    net: number | null;
}

/** One teammate of the WOWY player: the season with both, the player without him, him without the player, neither. */
export interface WowyLine {
    teammate: string;
    together: WowySide;
    without: WowySide;
    mateOnly: WowySide;
    neither: WowySide;
}

export interface OnOffTab {
    /** most minutes on first; null when a read failed (the section says so) */
    players: OnOffRow[] | null;
    /** player id -> name; an id with no name reads as `#<id>` */
    names: Map<string, string>;
    /** the WOWY player's id; null with no players */
    wowy: string | null;
    /** his teammates, most minutes together first */
    lines: WowyLine[];
    /** ?onoff=all: every row, with no minutes minimum */
    all: boolean;
}

/** The section hides on/off rows under this many minutes on the floor, and WOWY teammates under WOWY_MIN_MINUTES together, unless ?onoff=all. */
export const ON_OFF_MIN_MINUTES = 100;
export const WOWY_MIN_MINUTES = 50;

/** The rows shown: those over the minimum, or every row with ?onoff=all. */
export function shownPlayers(players: OnOffRow[], all: boolean): OnOffRow[] {
    return all ? players : players.filter((p) => p.minutes_on >= ON_OFF_MIN_MINUTES);
}
export function shownLines(lines: WowyLine[], all: boolean): WowyLine[] {
    return all ? lines : lines.filter((l) => l.together.minutes >= WOWY_MIN_MINUTES);
}

/**
 * A player whose games for the team are well short of the team's (under three quarters): traded, signed or hurt, so his
 * numbers may cover only part of its season (the † says which games). ponytail: one fixed share.
 */
const SHORT_SHARE = 0.75;
export function isShortTenure(p: Pick<OnOffRow, 'games' | 'team_games'>): boolean {
    return p.team_games > 0 && p.games < SHORT_SHARE * p.team_games;
}

/** A † row the producer has span columns for: its † names the team's games in the player's time with it. */
export function usesSpan(p: OnOffRow): boolean {
    return isShortTenure(p) && p.team_games_span != null && p.minutes_off_span != null;
}

/** The off side or on − off shown for one rating: the span column for a usesSpan row, the producer's main one otherwise (the same number since its off side is the span). */
export function sideValue(p: OnOffRow, m: Rating, side: 'on' | 'off' | 'diff'): number | null {
    return side !== 'on' && usesSpan(p) ? p[`${m}_${side}_span`] : p[`${m}_${side}`];
}

/** The producer's league percentile of the number shown: none for the off side (never ranked), nor for a span on − off that is not the ranked one (a row built before the off side was the span). */
export function shownPct(p: OnOffRow, m: Rating, side: 'on' | 'off' | 'diff'): number | null {
    return side === 'off' || sideValue(p, m, side) !== p[`${m}_${side}`] ? null : p[`${m}_${side}_pct`];
}

/** ?wowy=: one of the team's on/off players; anything else is the one with the most minutes on the floor. */
export function parseWowy(v: string | null, players: Pick<OnOffRow, 'player_id'>[]): string | null {
    return players.find((p) => String(p.player_id) === v) ? v : players.length ? String(players[0].player_id) : null;
}

/** The player's pairs from his side (the producer orders each pair by id, so he is player_id_a or player_id_b). */
export function wowyLines(pairs: WowyRow[], player: string | null): WowyLine[] {
    const side = (r: WowyRow, s: 'both' | 'a_only' | 'b_only' | 'neither'): WowySide => ({ minutes: r[`minutes_${s}`], net: r[`net_rtg_${s}`] });
    return pairs
        .filter((r) => String(r.player_id_a) === player || String(r.player_id_b) === player)
        .map((r) => {
            const isA = String(r.player_id_a) === player;
            return {
                teammate: String(isA ? r.player_id_b : r.player_id_a),
                together: side(r, 'both'),
                without: side(r, isA ? 'a_only' : 'b_only'),
                mateOnly: side(r, isA ? 'b_only' : 'a_only'),
                neither: side(r, 'neither'),
            };
        })
        .sort((x, y) => y.together.minutes - x.together.minutes);
}
