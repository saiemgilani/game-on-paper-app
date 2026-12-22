/**
 * The On/Off and WOWY section's pure steps (BB-G4): the WOWY player (?wowy=, whitelisted to the team's on/off players)
 * and that player's pairs, turned to read from his side. Nothing here aggregates: every number is the producer's row.
 */
import type { OnOffRow, Rating, WowyRow } from '../resources/onOff';
import { PRO_LEAGUES, type BasketballLeague } from './league';

/**
 * What the On − off half of the caption says about its rank (ACC-2026-0408): which of its ratings the producer ever ranks. From
 * sdv-py _common/rate_gates.py ON_OFF_MIN_N, whose On − off gate counts the thinner of the on and off samples: every rating for
 * the NBA (the net one needs 7,300 possessions each way), offense alone for the WNBA, none for college.
 */
const DIFF_RANKED: Record<BasketballLeague, string> = {
    nba: 'On − off needs a large sample both with and without the player, so few players are ranked on it, and only late in the season',
    wnba: 'On − off is ranked for ORtg only, late in the season; a WNBA season is too short to rank it for DRtg or Net',
    mbb: 'On − off is never ranked: a college season is too short',
    wbb: 'On − off is never ranked: a college season is too short',
};
/** The On/Off table's caption, the team page's and the player page's: `who` is ranked ("the player", or his name). */
export const onOffCaption = (league: BasketballLeague, who: string, anySpan = false): string =>
    `Per 100 possessions. A shaded rating is one ${who} is ranked on in the league, by percentile; a plain one has too few possessions to rank or is near the middle. ${DIFF_RANKED[league]}${anySpan && PRO_LEAGUES.includes(league) ? "; a † player's, over his time with the team, is never ranked" : ''}.`;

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
 * full-season off side carries games he was not there for. ponytail: one fixed share.
 */
const SHORT_SHARE = 0.75;
export function isShortTenure(p: Pick<OnOffRow, 'games' | 'team_games'>): boolean {
    return p.team_games > 0 && p.games < SHORT_SHARE * p.team_games;
}

/**
 * A † row the producer has span columns for: his off side and on − off are shown over his time with the team (the
 * team's games from his first game for it to his last), never the full season's. Everyone else keeps the full season.
 */
export function usesSpan(p: OnOffRow): boolean {
    return isShortTenure(p) && p.team_games_span != null && p.minutes_off_span != null;
}

/** The off side or on − off shown for one rating: the span column for a usesSpan row, the full season's otherwise. */
export function sideValue(p: OnOffRow, m: Rating, side: 'on' | 'off' | 'diff'): number | null {
    return side !== 'on' && usesSpan(p) ? p[`${m}_${side}_span`] : p[`${m}_${side}`];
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
