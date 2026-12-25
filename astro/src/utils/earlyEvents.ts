/**
 * Early-season tournaments ('bball-early-events', ACC-2026-0526): the Maui Invitational, Players Era, a campus round robin. ESPN's
 * schedule names a game's event in its note ("Southwest Maui Invitational - 3rd Place Game"); this groups a season's noted games
 * into events, splits an event into its separate brackets, and lays each bracket out by round. Pairings, scores and round names
 * are the schedule's: a champion is named only from a game ESPN labels the championship.
 */
import { isTrue } from '../resources/nbaGame';

export interface EventScheduleRow {
    id: number | string;
    game_date: string | null;
    date: string | null;
    status_type_name: string | null;
    status_type_completed: boolean | string | null;
    neutral_site: boolean | string | null;
    venue_full_name: string | null;
    notes_headline: string | null;
    home_id: number | string | null;
    home_abbreviation: string | null;
    home_display_name: string | null;
    home_score: number | string | null;
    away_id: number | string | null;
    away_abbreviation: string | null;
    away_display_name: string | null;
    away_score: number | string | null;
}

/** `id` null: the bracket has not filled this side yet */
export interface EventSide { id: number | null; name: string; abbreviation: string; score: number | null }
export interface EventGame {
    id: string;
    /** YYYY-MM-DD */
    day: string;
    /** the tip, as the schedule has it; orders a day's games */
    tip: string;
    /** "Championship", "3rd Place Game": only when ESPN says so */
    round: string | null;
    venue: string | null;
    neutral: boolean;
    completed: boolean;
    away: EventSide;
    home: EventSide;
    /** the pregame projection's home margin; null when there is none */
    projected: number | null;
}
export interface EventStanding {
    id: number;
    name: string;
    abbreviation: string;
    wins: number;
    losses: number;
    /** average margin; null before its first final */
    margin: number | null;
    /** average margin minus the projected one, over the finals with a projection */
    vsProjection: number | null;
}
export interface EventBracket {
    /** "Reef Division"; null when ESPN names none */
    name: string | null;
    rounds: EventGame[][];
    /** the champion first, then by record */
    standings: EventStanding[];
    champion: number | null;
    from: string;
    to: string;
}
export interface EarlyEvent {
    slug: string;
    name: string;
    from: string;
    to: string;
    brackets: EventBracket[];
    /** games under the event's name outside its brackets: campus games and one-off pairings */
    others: EventGame[];
    status: 'upcoming' | 'live' | 'final';
}

/** A conference against another ("ACC/SEC Men's Challenge", "Big Sky-Summit Challenge"): scheduled pairs, not a tournament. */
const CONFERENCE_CHALLENGE = /\S[/-]\S.*\bchallenge$/i;
const TITLE_GAME = /^(championship( game)?|title game|final)$/i;
const ROUND = /^(championship( game)?|title game|bracket final|final|semi-?finals?|quarter-?finals?|consolation( game)?|(3rd|third|5th|fifth|7th|seventh)([- ]place)( game)?)$/i;
const CAMPUS = /^campus (game|site)s?$/i;
/** a day's name, not a bracket's */
const DAY = /^(championship day|day \d+)$/i;
const NO_GAME = new Set(['STATUS_CANCELED', 'STATUS_POSTPONED', 'STATUS_FORFEIT']);

export const eventSlug = (name: string): string => name.normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

interface Noted extends EventGame { event: string; division: string | null; campus: boolean }

const side = (id: unknown, name: string | null, abbreviation: string | null, score: unknown, completed: boolean): EventSide => {
    const n = Number(id);
    // ESPN holds an unfilled bracket slot with a negative id
    const known = id != null && Number.isFinite(n) && n > 0;
    return { id: known ? n : null, name: known ? name ?? `Team ${n}` : 'TBD', abbreviation: known ? abbreviation ?? name ?? String(n) : 'TBD', score: completed && score != null ? Number(score) : null };
};

function noted(r: EventScheduleRow, projected: ReadonlyMap<string, number>): Noted | null {
    const [event, ...labels] = (r.notes_headline ?? '').split(' - ').map((p) => p.trim());
    if (!event || !r.game_date || CONFERENCE_CHALLENGE.test(event) || NO_GAME.has(r.status_type_name ?? '')) return null;
    const completed = isTrue(r.status_type_completed) && r.home_score != null && r.away_score != null && Number(r.home_score) !== Number(r.away_score);
    const id = String(r.id);
    const away = side(r.away_id, r.away_display_name, r.away_abbreviation, r.away_score, completed);
    const home = side(r.home_id, r.home_display_name, r.home_abbreviation, r.home_score, completed);
    return {
        event, id, day: String(r.game_date).slice(0, 10), tip: r.date ?? r.game_date, completed, venue: r.venue_full_name || null, neutral: isTrue(r.neutral_site),
        round: labels.find((l) => ROUND.test(l)) ?? null,
        division: labels.find((l) => !ROUND.test(l) && !CAMPUS.test(l) && !DAY.test(l)) ?? null,
        campus: labels.some((l) => CAMPUS.test(l)),
        away, home, projected: away.id === null || home.id === null ? null : projected.get(id) ?? null,
    };
}

const byTip = (a: EventGame, b: EventGame) => a.day.localeCompare(b.day) || a.tip.localeCompare(b.tip) || a.id.localeCompare(b.id);
const idsOf = (g: EventGame): number[] => [g.away.id, g.home.id].filter((id): id is number => id !== null);

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/**
 * The games as groups of teams that meet each other, directly or through a shared opponent. A game still waiting for its teams joins its
 * known team's group; with neither known, it joins together the games of its division (of the whole event when none share it) from the
 * days before it, because either half of a bracket can fill it. One that fits nowhere is left out.
 */
function connected(games: readonly Noted[]): Noted[][] {
    const parent = new Map<number, number>();
    const root = (id: number): number => {
        const p = parent.get(id) ?? id;
        if (p === id) return id;
        const r = root(p);
        parent.set(id, r);
        return r;
    };
    const paired = games.filter((g) => idsOf(g).length === 2);
    const anchor = new Map<Noted, number>();
    for (const g of paired) {
        const [a, b] = idsOf(g);
        parent.set(root(a), root(b));
        anchor.set(g, a);
    }
    for (const g of games) {
        if (anchor.has(g)) continue;
        const own = paired.filter((x) => idsOf(g).some((id) => idsOf(x).includes(id)));
        const before = paired.filter((x) => x.day <= g.day && daysBetween(x.day, g.day) <= 5);
        const division = before.filter((x) => x.division === g.division);
        const feeds = own.length ? own : division.length ? division : before;
        for (const x of feeds) parent.set(root(idsOf(x)[0]), root(idsOf(feeds[0])[0]));
        if (feeds.length) anchor.set(g, idsOf(feeds[0])[0]);
    }
    const groups = new Map<number, Noted[]>();
    for (const [g, id] of anchor) groups.set(root(id), [...(groups.get(root(id)) ?? []), g]);
    return [...groups.values()].map((g) => g.sort(byTip));
}

/**
 * A bracket needs three teams with two or more games, and at least half its teams there for more than one. While some games wait for
 * their teams, it needs three games for every four teams instead.
 */
function isBracket(games: readonly Noted[]): boolean {
    const played = new Map<number, number>();
    for (const id of games.flatMap(idsOf)) played.set(id, (played.get(id) ?? 0) + 1);
    if (games.some((g) => idsOf(g).length < 2)) return played.size >= 3 && games.length * 4 >= played.size * 3;
    const repeat = [...played.values()].filter((n) => n > 1).length;
    return repeat >= 3 && repeat * 2 >= played.size;
}

/** The name most of the bracket's games carry. */
function divisionOf(games: readonly Noted[]): string | null {
    const count = new Map<string, number>();
    for (const g of games) if (g.division) count.set(g.division, (count.get(g.division) ?? 0) + 1);
    const best = [...count].sort((a, b) => b[1] - a[1])[0];
    return best && best[1] * 2 > games.length ? best[0] : null;
}

const PLACE = [/^(championship( game)?|title game|(bracket )?final)$/i, /^(3|third)/i, /^(5|fifth)/i, /^(7|seventh)/i];
const placeOf = (g: EventGame) => { const i = g.round === null ? -1 : PLACE.findIndex((p) => p.test(g.round!)); return i < 0 ? PLACE.length : i; };

/**
 * A game's round is its teams' first, second or third game in the bracket; one with a side still to be decided goes after every
 * earlier day's round, and a third, fifth or seventh place game beside the others. The last round reads championship first, then the places;
 * each earlier round follows the order its teams have in the next one, so a semifinal sits beside the final it feeds.
 */
function roundsOf(games: readonly Noted[]): Noted[][] {
    const seen = new Map<number, number>();
    const rounds: Noted[][] = [];
    for (const g of games) {
        let n = 1 + Math.max(0, ...idsOf(g).map((id) => seen.get(id) ?? 0));
        if (idsOf(g).length < 2) {
            const place = (x: EventGame) => placeOf(x) > 0 && placeOf(x) < PLACE.length;
            const beside = place(g) ? rounds.findIndex((r) => r.some(place)) : -1;
            n = Math.max(n, beside >= 0 ? beside + 1 : 1 + rounds.reduce((last, r, i) => (r.some((x) => x.day < g.day) ? i + 1 : last), 0));
        }
        for (const id of idsOf(g)) seen.set(id, n);
        (rounds[n - 1] ??= []).push(g);
    }
    for (let i = rounds.length - 1; i >= 0; i--) {
        const next = (rounds[i + 1] ?? []).flatMap(idsOf);
        const at = (g: EventGame) => Math.min(...idsOf(g).map((id) => next.indexOf(id)).map((k) => (k < 0 ? Infinity : Math.floor(k / 2))));
        // a stable sort: ties keep the order of play
        rounds[i].sort((a, b) => placeOf(a) - placeOf(b) || (at(a) === at(b) ? 0 : at(a) - at(b)));
    }
    return rounds;
}

function standingsOf(games: readonly EventGame[], champion: number | null): EventStanding[] {
    const rows = new Map<number, EventStanding & { margins: number[]; beats: number[] }>();
    for (const g of games) for (const [s, sign] of [[g.away, -1], [g.home, 1]] as const) {
        if (s.id === null) continue;
        const row = rows.get(s.id) ?? { id: s.id, name: s.name, abbreviation: s.abbreviation, wins: 0, losses: 0, margin: null, vsProjection: null, margins: [], beats: [] };
        rows.set(s.id, row);
        if (!g.completed) continue;
        const margin = sign * (g.home.score! - g.away.score!);
        if (margin > 0) row.wins++; else row.losses++;
        row.margins.push(margin);
        if (g.projected !== null) row.beats.push(margin - sign * g.projected);
    }
    const mean = (v: readonly number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
    return [...rows.values()]
        .map(({ margins, beats, ...r }) => ({ ...r, margin: mean(margins), vsProjection: mean(beats) }))
        .sort((a, b) => Number(b.id === champion) - Number(a.id === champion) || b.wins - a.wins || a.losses - b.losses || (b.margin ?? 0) - (a.margin ?? 0) || a.name.localeCompare(b.name));
}

const plain = ({ event: _e, division: _d, campus: _c, ...g }: Noted): EventGame => g;

function bracketOf(games: Noted[]): EventBracket {
    // one title game names the champion; two under one bracket name none
    const finals = games.filter((g) => g.round !== null && TITLE_GAME.test(g.round));
    const final = finals.length === 1 && finals[0].completed ? finals[0] : null;
    const champion = final && (final.home.score! > final.away.score! ? final.home.id : final.away.id);
    return { name: divisionOf(games), rounds: roundsOf(games).map((r) => r.map(plain)), standings: standingsOf(games, champion), champion, from: games[0].day, to: games[games.length - 1].day };
}

export function earlyEvents(rows: readonly EventScheduleRow[], projected: ReadonlyMap<string, number> = new Map()): EarlyEvent[] {
    const byName = new Map<string, Noted[]>();
    for (const g of rows.map((r) => noted(r, projected)).filter((g): g is Noted => g !== null).sort(byTip)) {
        const key = eventSlug(g.event);
        byName.set(key, [...(byName.get(key) ?? []), g]);
    }
    return [...byName].flatMap(([slug, games]) => {
        const brackets = connected(games.filter((g) => !g.campus)).filter(isBracket);
        if (brackets.length === 0) return [];
        const placed = new Set(brackets.flat());
        const others = games.filter((g) => !placed.has(g));
        const all = brackets.flat();
        const done = all.filter((g) => g.completed).length;
        return [{
            slug, name: games[0].event, brackets: brackets.map(bracketOf).sort((a, b) => a.from.localeCompare(b.from) || b.standings.length - a.standings.length), others: others.map(plain),
            from: all.reduce((d, g) => (g.day < d ? g.day : d), all[0].day), to: all.reduce((d, g) => (g.day > d ? g.day : d), all[0].day),
            status: done === 0 ? 'upcoming' as const : done === all.length ? 'final' as const : 'live' as const,
        }];
    }).sort((a, b) => a.from.localeCompare(b.from) || a.name.localeCompare(b.name));
}

export const eventTeams = (e: EarlyEvent): EventStanding[] => e.brackets.flatMap((b) => b.standings);

/** The event's best: every bracket's champion, or, where ESPN labels no title game, the teams with no loss once it is over. */
export function eventWinners(e: EarlyEvent): EventStanding[] {
    return e.brackets.flatMap((b) => (b.champion !== null ? b.standings.filter((t) => t.id === b.champion) : e.status === 'final' ? b.standings.filter((t) => t.wins > 1 && t.losses === 0) : []));
}

/** The next games of every event, soonest first. */
export function nextGames(events: readonly EarlyEvent[], today: string, limit: number): { event: EarlyEvent; game: EventGame }[] {
    return events.flatMap((event) => event.brackets.flatMap((b) => b.rounds.flat()).filter((g) => !g.completed && g.day >= today).map((game) => ({ event, game })))
        .sort((a, b) => byTip(a.game, b.game)).slice(0, limit);
}

/** The buildings its bracket games are in, the busiest first. */
export function eventVenues(e: EarlyEvent): string[] {
    const count = new Map<string, number>();
    for (const g of e.brackets.flatMap((b) => b.rounds.flat())) if (g.venue) count.set(g.venue, (count.get(g.venue) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1]).map(([v]) => v);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Nov 24" */
export const shortDay = (day: string): string => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;
/** "Nov 24 to 26", "Nov 29 to Dec 1" */
export const dayRange = (from: string, to: string): string => (from === to ? shortDay(from) : `${shortDay(from)} to ${from.slice(0, 7) === to.slice(0, 7) ? Number(to.slice(8, 10)) : shortDay(to)}`);
