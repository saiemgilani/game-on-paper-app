/**
 * Play Finder (`/pro/plays`, 'play-finder', ACC-2026-0373): the search a URL asks for, and which plays of one team's season
 * match it. The Data API is asked for the whole team-season (data.ts, one bounded query); everything here runs on that answer,
 * so no filter can make the query larger. Values are whitelisted: anything else is dropped, never passed on.
 */
import type { League } from '../../utils/league';

export type PlayLeague = Extract<League, 'cfb' | 'nfl'>;

/** One play, as the API has it. EPA and the win probabilities are the offense's; on a kickoff the offense is the receiving team. */
export interface FinderPlay {
    /** the play's place in its game, from 1 */
    number: number;
    id: string;
    period: number;
    clock: string | null;
    type: string;
    text: string | null;
    offense: number | null;
    down: number | null;
    distance: number | null;
    /** yards from the offense's spot to the goal line it attacks */
    toGoal: number | null;
    yards: number | null;
    /** the score after the play */
    homeScore: number | null;
    awayScore: number | null;
    scoring: boolean;
    pass: boolean;
    rush: boolean;
    turnover: boolean;
    passer: string | null;
    rusher: string | null;
    receiver: string | null;
    epa: number | null;
    wpBefore: number | null;
    wpa: number | null;
}
export interface FinderSide { id: number; name: string; abbreviation: string }
export interface FinderGame {
    id: number;
    week: number | null;
    /** the kickoff, UTC */
    date: string | null;
    postseason: boolean;
    neutral: boolean;
    home: FinderSide;
    away: FinderSide;
    /** in game order */
    plays: FinderPlay[];
}
/** A play that matches, with its game. */
export interface FoundPlay { play: FinderPlay; game: FinderGame }

export const PLAY_SIDES = [['', 'Offense'], ['def', 'Defense'], ['both', 'Both']] as const;
export const PLAY_DOWNS = [['', 'Any down'], ['1', '1st'], ['2', '2nd'], ['3', '3rd'], ['4', '4th']] as const;
export const PLAY_DISTANCES = [['', 'Any distance'], ['short', '1 to 3 yards'], ['medium', '4 to 6 yards'], ['long', '7+ yards']] as const;
export const PLAY_SPOTS = [['', 'Anywhere'], ['own20', 'Own 1 to 20'], ['own', 'Own 21 to 50'], ['opp', 'Opponent 49 to 21'], ['red', 'Red zone'], ['goal', 'Inside the 5']] as const;
export const PLAY_SCORES = [['', 'Any score'], ['lead', 'Leading'], ['tied', 'Tied'], ['trail', 'Trailing'], ['close', 'Within 8'], ['up9', 'Ahead by 9+'], ['down9', 'Behind by 9+']] as const;
export const PLAY_TYPES = [['', 'All plays'], ['pass', 'Pass'], ['run', 'Run'], ['punt', 'Punt'], ['fg', 'Field goal'], ['kickoff', 'Kickoff'], ['penalty', 'Penalty']] as const;
export const PLAY_RESULTS = [['', 'Any result'], ['td', 'Touchdown'], ['first', 'Gained the first down'], ['short', 'Short of the first down'], ['big', 'Gain of 20+'], ['loss', 'Loss of yards'], ['sack', 'Sack'], ['inc', 'Incomplete'], ['to', 'Interception or lost fumble']] as const;
export const PLAY_SORTS = [['', 'Game order'], ['epa', 'Highest EPA'], ['epa-low', 'Lowest EPA'], ['wpa', 'Biggest WPA']] as const;

type Key<T extends readonly (readonly [string, string])[]> = T[number][0];
export interface PlayFilter {
    league: PlayLeague;
    season: number;
    /** null: no team yet, so no read */
    team: number | null;
    side: Key<typeof PLAY_SIDES>;
    opp: number | null;
    down: Key<typeof PLAY_DOWNS>;
    dist: Key<typeof PLAY_DISTANCES>;
    spot: Key<typeof PLAY_SPOTS>;
    score: Key<typeof PLAY_SCORES>;
    type: Key<typeof PLAY_TYPES>;
    player: string;
    result: Key<typeof PLAY_RESULTS>;
    sort: Key<typeof PLAY_SORTS>;
    page: number;
}
export interface PlayOptions { league: PlayLeague; seasons: readonly number[]; teamIds: readonly number[] }

/** Longest player name read from a URL. */
export const PLAYER_MAX = 60;
/** Plays on one page. */
export const PLAY_ROWS = 100;

const pick = <T extends readonly (readonly [string, string])[]>(raw: string | null, options: T): Key<T> =>
    (options.some(([key]) => key === raw) ? raw : '') as Key<T>;
const whole = (raw: string | null): number | null => (raw && /^\d{1,9}$/.test(raw) ? Number(raw) : null);

/** The league a URL asks for: college football unless it says NFL. */
export const playLeague = (params: URLSearchParams): PlayLeague => (params.get('league') === 'nfl' ? 'nfl' : 'cfb');

/** The filter a URL asks for. An unknown team or opponent is none, a season outside the list the latest one. */
export function parsePlayFilter(params: URLSearchParams, { league, seasons, teamIds }: PlayOptions): PlayFilter {
    const id = (key: string) => { const n = whole(params.get(key)); return n !== null && teamIds.includes(n) ? n : null; };
    const season = whole(params.get('season'));
    return {
        league,
        season: season !== null && seasons.includes(season) ? season : seasons[seasons.length - 1],
        team: id('team'),
        side: pick(params.get('side'), PLAY_SIDES),
        // an opponent can be a team outside the list (an FCS school in an old season): the page checks it against the games
        opp: whole(params.get('opp')),
        down: pick(params.get('down'), PLAY_DOWNS),
        dist: pick(params.get('dist'), PLAY_DISTANCES),
        spot: pick(params.get('spot'), PLAY_SPOTS),
        score: pick(params.get('score'), PLAY_SCORES),
        type: pick(params.get('type'), PLAY_TYPES),
        player: (params.get('player') ?? '').trim().slice(0, PLAYER_MAX),
        result: pick(params.get('result'), PLAY_RESULTS),
        sort: pick(params.get('sort'), PLAY_SORTS),
        page: Math.max(1, whole(params.get('page')) ?? 1),
    };
}

/** A search's shortest link: what is at its default stays out. */
export function playHref(path: string, filter: PlayFilter, current: number): string {
    const params = new URLSearchParams();
    if (filter.league !== 'cfb') params.set('league', filter.league);
    if (filter.team !== null) params.set('team', String(filter.team));
    if (filter.season !== current) params.set('season', String(filter.season));
    if (filter.opp !== null) params.set('opp', String(filter.opp));
    for (const key of ['side', 'down', 'dist', 'spot', 'score', 'type', 'player', 'result', 'sort'] as const) if (filter[key]) params.set(key, filter[key]);
    if (filter.page > 1) params.set('page', String(filter.page));
    const query = params.toString();
    return query ? `${path}?${query}` : path;
}

/** Rows ESPN lists among the plays that are not plays. */
const NOT_A_PLAY = /^(official )?timeout|two-minute warning|^end (of|period)|^start of|^coin toss/i;
export const isPlay = (play: Pick<FinderPlay, 'type'>): boolean => !NOT_A_PLAY.test(play.type);

/** A try after a touchdown, as ESPN ("Two-Point Conversion", "2pt") or the processor ("Two Point Pass") names it. */
const TRY = /two[ -]point|2pt|conversion/i;
const isPenalty = (p: FinderPlay) => /^penalty/i.test(p.type);
/** A pass or a run that counted, on a down (not a try after a touchdown). */
const isSnap = (p: FinderPlay) => (p.pass || p.rush) && !isPenalty(p) && !TRY.test(p.type) && p.down !== null && p.down > 0;

const TYPE: Record<Exclude<PlayFilter['type'], ''>, (p: FinderPlay) => boolean> = {
    pass: (p) => p.pass && !isPenalty(p),
    run: (p) => p.rush && !p.pass && !isPenalty(p),
    punt: (p) => /punt/i.test(p.type),
    fg: (p) => /field goal/i.test(p.type),
    kickoff: (p) => /kickoff/i.test(p.type),
    penalty: isPenalty,
};
const RESULT: Record<Exclude<PlayFilter['result'], ''>, (p: FinderPlay) => boolean> = {
    td: (p) => /touchdown/i.test(p.type),
    // a touchdown on a pass or run gains the first down too, however ESPN words the distance on goal to go
    first: (p) => isSnap(p) && !p.turnover && (/touchdown/i.test(p.type) || (p.yards !== null && p.distance !== null && p.yards >= p.distance)),
    short: (p) => isSnap(p) && !p.turnover && !/touchdown/i.test(p.type) && p.yards !== null && p.distance !== null && p.yards < p.distance,
    big: (p) => isSnap(p) && !p.turnover && p.yards !== null && p.yards >= 20,
    // a turnover's yards can be the return's, but a sack's are the sack's
    loss: (p) => isSnap(p) && (!p.turnover || RESULT.sack(p)) && p.yards !== null && p.yards < 0,
    // a sack that ends in a fumble has the recovery's type: only its text says sacked
    sack: (p) => /\bsack/i.test(p.type) || (p.pass && !isPenalty(p) && /\bsacked\b/i.test(p.text ?? '')),
    inc: (p) => /incompletion/i.test(p.type),
    to: (p) => p.turnover,
};
const DISTANCE: Record<Exclude<PlayFilter['dist'], ''>, (yards: number) => boolean> = {
    short: (d) => d <= 3,
    medium: (d) => d >= 4 && d <= 6,
    long: (d) => d >= 7,
};
/** By yards to the goal line. */
const SPOT: Record<Exclude<PlayFilter['spot'], ''>, (toGoal: number) => boolean> = {
    own20: (y) => y >= 80,
    own: (y) => y >= 50 && y < 80,
    opp: (y) => y > 20 && y < 50,
    red: (y) => y <= 20,
    goal: (y) => y <= 5,
};
/** By the team's lead before the play. */
const SCORE: Record<Exclude<PlayFilter['score'], ''>, (lead: number) => boolean> = {
    lead: (n) => n > 0,
    tied: (n) => n === 0,
    trail: (n) => n < 0,
    close: (n) => Math.abs(n) <= 8,
    up9: (n) => n >= 9,
    down9: (n) => n <= -9,
};

/** A name as it is compared: no accents, no punctuation, lower case ("Ja'Marr" and "JaMarr" are one). */
export const foldName = (name: string): string => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();

const SUFFIX = / (jr|sr|ii|iii|iv|v)$/;
/** "G.Bernard" or "Ja.Smith", but not "T.J. Hockenson": the start of a first name and the rest. */
const SHORT_NAME = /^(\p{L}{1,3})\.\s*(?!\p{L}\.)(.+)$/u;
const namesOf = (p: FinderPlay): string[] => [p.passer, p.rusher, p.receiver].filter((n): n is string => !!n);

/**
 * Some rows shorten a player's first name to an initial. This gives the full name the same team's other plays use,
 * and the name as it is when none or more than one of them fits.
 */
export function fullNames(games: readonly FinderGame[]): (name: string, offense: FinderPlay['offense']) => string {
    // by team and last name: each full name, keyed without its suffix so "Luther Burden" and "Luther Burden III" are one
    const known = new Map<string, Map<string, string>>();
    for (const { plays } of games) for (const p of plays) for (const n of namesOf(p)) {
        const plain = foldName(n).replace(SUFFIX, ''), space = plain.indexOf(' ');
        if (space < 0 || SHORT_NAME.test(n)) continue;
        const key = `${p.offense}:${plain.slice(space + 1)}`;
        const mine = known.get(key) ?? new Map<string, string>();
        known.set(key, mine);
        if (n.length > (mine.get(plain)?.length ?? 0)) mine.set(plain, n);
    }
    return (name, offense) => {
        const [, first, last] = SHORT_NAME.exec(name) ?? [];
        if (!first) return name;
        const fits = [...(known.get(`${offense}:${foldName(last).replace(SUFFIX, '')}`) ?? [])].filter(([plain]) => plain.startsWith(foldName(first)));
        return fits.length === 1 ? fits[0][1] : name;
    };
}

/** A down, a distance or a spot is a scrimmage play's: a kickoff's row says 1st and 10 and a try's says nothing real. */
const isScrimmage = (p: FinderPlay) => p.down !== null && p.down > 0 && !TRY.test(p.type) && !/kickoff|extra point/i.test(p.type);

export const opponentOf = (game: FinderGame, team: number): FinderSide => (game.home.id === team ? game.away : game.home);

/** The plays of `games` that match, in the order asked for. */
export function findPlays(games: readonly FinderGame[], team: number, filter: PlayFilter): FoundPlay[] {
    const found: FoundPlay[] = [];
    const name = foldName(filter.player);
    const full = name ? fullNames(games) : null;
    for (const game of games) {
        if (filter.opp !== null && opponentOf(game, team).id !== filter.opp) continue;
        const isHome = game.home.id === team;
        // the API's score is the one after the play, so the score a play started at is the row before's
        let lead = 0;
        for (const play of game.plays) {
            const before = lead;
            if (play.homeScore !== null && play.awayScore !== null) lead = isHome ? play.homeScore - play.awayScore : play.awayScore - play.homeScore;
            if (!isPlay(play)) continue;
            if (filter.side !== 'both' && (play.offense === team) !== (filter.side === '')) continue;
            if (filter.type && !TYPE[filter.type](play)) continue;
            if (filter.result && !RESULT[filter.result](play)) continue;
            if ((filter.down || filter.dist || filter.spot) && !isScrimmage(play)) continue;
            if (filter.down && play.down !== Number(filter.down)) continue;
            if (filter.dist && (play.distance === null || !DISTANCE[filter.dist](play.distance))) continue;
            if (filter.spot && (play.toGoal === null || !SPOT[filter.spot](play.toGoal))) continue;
            if (filter.score && !SCORE[filter.score](before)) continue;
            if (full && !namesOf(play).some((n) => foldName(n).includes(name) || foldName(full(n, play.offense)).includes(name))) continue;
            found.push({ play, game });
        }
    }
    // a play without the number goes last; equal ones stay in game order (the sort is stable)
    const by = (value: (p: FinderPlay) => number | null) => found.sort((a, b) => (value(b.play) ?? -Infinity) - (value(a.play) ?? -Infinity) || 0);
    if (filter.sort === 'epa') by((p) => p.epa);
    if (filter.sort === 'epa-low') by((p) => (p.epa === null ? null : -p.epa));
    if (filter.sort === 'wpa') by((p) => (p.wpa === null ? null : Math.abs(p.wpa)));
    return found;
}

/** The passers, runners and receivers of a team's plays, for the name box's suggestions. */
export function playersOf(games: readonly FinderGame[], team: number, side: PlayFilter['side']): string[] {
    const names = new Set<string>(), full = fullNames(games);
    for (const { plays } of games) for (const p of plays) {
        if (side !== 'both' && (p.offense === team) !== (side === '')) continue;
        for (const n of namesOf(p)) names.add(full(n, p.offense));
    }
    return [...names].sort((a, b) => a.localeCompare(b));
}
