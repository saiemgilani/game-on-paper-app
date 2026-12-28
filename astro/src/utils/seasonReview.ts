/**
 * Season review ('cfb-season-review', /team/<id>/review): one college team's season as tables and as sentences built from fixed
 * rules. Nothing is judged by hand: every sentence is one rule below over the season's own rows, so the same rows always give the
 * same text. The words are plain strings; the component links the games.
 */
import { formatNumber, formatPercent } from './statDisplay';
import { numberOrNull } from './numberDisplay';
import { ordinal } from './rankDisplay';
import { ONE_SCORE, recordOf, tally, type Result, type TeamGame } from './teamGames';

/** The first season with a team game log, a GEI and season ranks (cfb.adv_team_gamelog, cfb.game_excitement, cfb.team_summaries). */
export const REVIEW_FIRST_SEASON = 2004;
/** A run of wins or losses gets a sentence from here on. */
const RUN = 4;
/** Deserved wins this close to the wins say the record was about right. */
const EVEN_LUCK = 0.25;

export interface ReviewLogRow { game_id: number; team_id: number; EPA_per_play: number | null }
export interface ReviewExcitementRow { game_id: number; gei: number | null; lead_changes: number | null; gei_rank: number | null; gei_n: number | null }
export interface ReviewReturningRow { team_id: number; off_returning: number | null; def_returning: number | null; overall_returning: number | null; is_estimated?: boolean | null }
export type ReviewSummaryRow = { team_id: number } & Record<string, number | null>;

/** The free team boards' unit numbers (SDV_TEAM_METRIC_CATEGORIES offensive and defensive); each `_rank` has 1 as the best. */
export const REVIEW_UNITS = [
    { key: 'EPAplay', label: 'EPA/Play', off: 'offense', def: 'defense', rate: false, tail: '' },
    // the summary row's opponent-adjusted pair, whose columns are named the other way around
    { key: 'adj', label: 'Adj EPA/Play', off: 'offense', def: 'defense', rate: false, tail: '_epa' },
    { key: 'EPAplay', label: 'EPA/Dropback', off: 'passing offense', def: 'pass defense', rate: false, tail: '_pass' },
    { key: 'EPAplay', label: 'EPA/Rush', off: 'rushing offense', def: 'run defense', rate: false, tail: '_rush' },
    { key: 'success', label: 'Success Rate', off: 'success rate on offense', def: 'success rate allowed', rate: true, tail: '' },
] as const;
export const LUCK_COLUMNS = ['deserved_wins', 'luck_wins', 'luck_wins_rank', 'paper_index_wins', 'paper_index_games_n'] as const;
export const REVIEW_SUMMARY_COLUMNS: readonly string[] = [
    ...REVIEW_UNITS.flatMap((u) => (['off', 'def'] as const).flatMap((s) => [`${u.key}_${s}${u.tail}`, `${u.key}_${s}${u.tail}_rank`])), ...LUCK_COLUMNS,
];

/** One of the season's games with how it was played: the EPA per play the team had over its opponent, and the game's excitement. */
export interface ReviewGame extends TeamGame { net: number | null; gei: number | null; geiRank: number | null; geiOf: number | null; leadChanges: number | null }
export interface UnitCell { value: string; rank: number | null }
export interface UnitLine { label: string; off: UnitCell; def: UnitCell }
export interface SeasonReview {
    season: number;
    /** the season is over: its text is in the past tense, and it says what returned */
    done: boolean;
    games: ReviewGame[];
    record: string;
    story: string[];
    best: ReviewGame | null; worst: ReviewGame | null; wildest: ReviewGame | null;
    played: string[];
    units: UnitLine[]; ranked: number; unitText: string | null;
    luck: string | null;
    returning: string | null;
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const VERB: Record<Result, string> = { W: 'win over', L: 'loss to', T: 'tie with' };
/** The opponent's name as the text says it; the team index has the current one, the schedule the one it kept. */
export type NameOf = (opponent: TeamGame['opponent']) => string;
/** "a 45-7 win over Marshall": the winner's points first, as a score is read. */
const scored = (g: TeamGame, name: NameOf): string => `${Math.max(g.pf, g.pa)}-${Math.min(g.pf, g.pa)} ${VERB[g.result]} ${name(g.opponent)}`;

/** The same with its article: "an 8-7 win over", "a 45-7 win over". */
const aScored = (g: TeamGame, name: NameOf): string => { const s = scored(g, name); return `${/^(8|11\b|18\b)/.test(s) ? 'an' : 'a'} ${s}`; };

/** The longest run of one result, in the order played. */
export function longestRun(games: readonly TeamGame[], result: Result): number {
    let best = 0, now = 0;
    for (const g of games) { now = g.result === result ? now + 1 : 0; best = Math.max(best, now); }
    return best;
}

/** The season's games with both teams' EPA per play set against each other; a game the log does not have keeps a null. */
export function reviewGames(games: readonly TeamGame[], id: string, log: readonly ReviewLogRow[], excitement: readonly ReviewExcitementRow[]): ReviewGame[] {
    const played = new Map(log.map((r) => [`${r.game_id}:${r.team_id}`, numberOrNull(r.EPA_per_play)]));
    const gei = new Map(excitement.map((r) => [String(r.game_id), r]));
    return games.map((g) => {
        const own = played.get(`${g.gameId}:${id}`) ?? null, opp = played.get(`${g.gameId}:${g.opponent.id}`) ?? null, x = gei.get(g.gameId);
        return {
            ...g, net: own === null || opp === null ? null : own - opp,
            gei: numberOrNull(x?.gei), geiRank: numberOrNull(x?.gei_rank), geiOf: numberOrNull(x?.gei_n), leadChanges: numberOrNull(x?.lead_changes),
        };
    });
}

/** The game with the most of `value`; the earlier one when two are level. */
function top(games: readonly ReviewGame[], value: (g: ReviewGame) => number | null): ReviewGame | null {
    let best: ReviewGame | null = null;
    for (const g of games) if (value(g) !== null && (best === null || value(g)! > value(best)!)) best = g;
    return best;
}

function storyOf(name: string, season: number, done: boolean, games: readonly TeamGame[], before: readonly TeamGame[], nameOf: NameOf): string[] {
    const t = tally(games), out: string[] = [];
    const bowls = games.filter((g) => g.postseason), last = bowls.at(-1);
    out.push(done ? `${name} finished the ${season} season ${recordOf(games)}.` : `${name} is ${recordOf(games)} in the ${season} season.`);
    if (last) out.push(`${done ? 'It ended with' : 'Their latest postseason game was'} ${aScored(last, nameOf)}${last.note ? ` (${last.note})` : ''}.`);
    else if (done) out.push('They did not play in the postseason.');
    // the name in the sentence after a bowl, where "They" could be the opponent just named
    let who = last ? name : 'They';
    if (done && before.length > 0) {
        const more = t.wins - tally(before).wins;
        out.push(more === 0 ? `${who} won as many games as in ${season - 1} (${recordOf(before)}).` : `${who} won ${count(Math.abs(more), `${more > 0 ? 'more' : 'fewer'} game`)} than in ${season - 1} (${recordOf(before)}).`);
        who = 'They';
    }
    const per = (v: number) => formatNumber(v / games.length, 1, 1), gap = t.pf - t.pa;
    out.push(gap === 0 ? `${who} scored ${per(t.pf)} points a game and allowed as many.` : `${gap > 0 ? `${who} outscored opponents` : `Opponents outscored ${who === 'They' ? 'them' : who}`} by ${per(Math.abs(gap))} points a game, ${per(Math.max(t.pf, t.pa))} to ${per(Math.min(t.pf, t.pa))}.`);
    // the name, not "They", which after "Opponents outscored them" could be the opponents
    const close = games.filter((g) => Math.abs(g.pf - g.pa) <= ONE_SCORE), ranked = games.filter((g) => g.opponent.rank !== null);
    out.push(`${close.length === 0 ? `None of ${name}'s games was decided by ${ONE_SCORE} points or fewer` : `${name} went ${recordOf(close)} in games decided by ${ONE_SCORE} points or fewer`}${ranked.length === 0 ? ' and they played no ranked team' : `${close.length === 0 ? ', and they went' : ' and'} ${recordOf(ranked)} against ranked teams`}.`);
    const wins = longestRun(games, 'W'), losses = longestRun(games, 'L');
    if (wins >= RUN && wins === games.length) out.push('They won every game.');
    else if (losses >= RUN && losses === games.length) out.push('They lost every game.');
    else {
        if (wins >= RUN) out.push(`Their longest winning streak was ${wins} games.`);
        if (losses >= RUN) out.push(`Their longest losing streak was ${losses} games.`);
    }
    return out;
}

function playedText(games: readonly ReviewGame[], best: ReviewGame | null, worst: ReviewGame | null, wildest: ReviewGame | null, nameOf: NameOf): string[] {
    const out: string[] = [], per = (g: ReviewGame) => `${formatNumber(Math.abs(g.net!), 2, 2)} EPA per play ${g.net! >= 0 ? 'better' : 'worse'} than their opponent`;
    if (best && worst && best !== worst) {
        out.push(`Their best performance was the ${scored(best, nameOf)}, ${per(best)}.`);
        out.push(`Their worst was the ${scored(worst, nameOf)}, ${per(worst)}.`);
        const stolen = games.filter((g) => g.net !== null && g.net < 0 && g.result === 'W').length, lost = games.filter((g) => g.net !== null && g.net > 0 && g.result === 'L').length;
        out.push(stolen + lost === 0 ? 'Every one of their games was won by the team that was better per play.'
            : `They won ${stolen === 0 ? 'no game' : count(stolen, 'game')} in which the other team was better per play, and lost ${lost === 0 ? 'none' : lost} in which they were better themselves.`);
    }
    if (wildest) {
        out.push(`Their most exciting game was the ${scored(wildest, nameOf)}${wildest.leadChanges === null ? '' : `, with ${wildest.leadChanges === 0 ? 'no lead changes' : count(wildest.leadChanges, 'lead change')}`}${wildest.geiRank === null || wildest.geiOf === null ? '' : `: ${ordinal(wildest.geiRank)} of the season's ${wildest.geiOf} rated games by excitement`}.`);
    }
    return out;
}

function unitsOf(row: ReviewSummaryRow | undefined, n: number): Pick<SeasonReview, 'units' | 'unitText'> {
    if (!row) return { units: [], unitText: null };
    const cell = (key: string, rate: boolean): UnitCell => {
        const v = numberOrNull(row[key]);
        return { value: v === null ? '—' : rate ? formatPercent(v, 1) : formatNumber(v, 2, 2), rank: numberOrNull(row[`${key}_rank`]) };
    };
    const units = REVIEW_UNITS.map((u) => ({ label: u.label, off: cell(`${u.key}_off${u.tail}`, u.rate), def: cell(`${u.key}_def${u.tail}`, u.rate) }));
    // the passing and rushing lines, so the text names a part of the team and not its sum
    const parts = REVIEW_UNITS.flatMap((u, i) => u.tail !== '_pass' && u.tail !== '_rush' ? [] : [{ name: u.off as string, rank: units[i].off.rank }, { name: u.def as string, rank: units[i].def.rank }])
        .flatMap((p) => p.rank === null ? [] : [{ name: p.name, rank: p.rank }]).sort((a, b) => a.rank - b.rank);
    if (parts.length < 2 || parts[0].rank === parts.at(-1)!.rank) return { units, unitText: null };
    return { units, unitText: `Their strongest part was their ${parts[0].name}, ${ordinal(parts[0].rank)} of ${n} FBS teams, and their weakest their ${parts.at(-1)!.name}, ${ordinal(parts.at(-1)!.rank)}.` };
}

/**
 * The luck line. The Paper Index counts each game with enough play-by-play, FCS opponents included, so an older season can be short of games:
 * the line then says how many it counts. A count that cannot fit the record (a win or a loss too many) has a game's winner wrong, so there is no line.
 */
export function luckText(row: ReviewSummaryRow | undefined, n: number, done: boolean, own: { wins: number; losses: number }): string | null {
    const deserved = numberOrNull(row?.deserved_wins), luck = numberOrNull(row?.luck_wins), rank = numberOrNull(row?.luck_wins_rank);
    const wins = numberOrNull(row?.paper_index_wins), counted = numberOrNull(row?.paper_index_games_n), games = own.wins + own.losses;
    if (deserved === null || luck === null || wins === null || counted === null || wins > own.wins || counted - wins > own.losses) return null;
    const short = counted < games;
    const lead = `${short ? `In the ${counted} of their ${games} games we have play-by-play for, their` : 'Their'} play was worth ${formatNumber(deserved, 1, 1)} wins and they ${done ? 'won' : 'have won'} ${wins}`;
    if (Math.abs(luck) < EVEN_LUCK) return `${lead}: about what they deserved.`;
    const place = rank === null ? '' : luck > 0 ? `, the ${ordinal(rank)} most of ${n} FBS teams` : `, the ${ordinal(n - rank + 1)} fewest of ${n} FBS teams`;
    return `${lead}: ${formatNumber(Math.abs(luck), 1, 1)} ${luck > 0 ? 'more' : 'fewer'} than they deserved${place}.`;
}

/** What came back the season after, ranked among that season's FBS teams; null when there is no row to read. */
export function returningText(season: number, id: string, rows: readonly ReviewReturningRow[], fbs: ReadonlySet<string>): string | null {
    const teams = rows.filter((r) => fbs.has(String(r.team_id)) && numberOrNull(r.overall_returning) !== null), own = teams.find((r) => String(r.team_id) === id);
    if (!own) return null;
    const pct = (v: number) => formatPercent(v, 0), off = numberOrNull(own.off_returning), def = numberOrNull(own.def_returning);
    const sides = [off === null ? null : `${pct(off)} on offense`, def === null ? null : `${pct(def)} on defense`].filter((s) => s !== null).join(' and ');
    const rank = 1 + teams.filter((r) => r.overall_returning! > own.overall_returning!).length;
    return `${pct(own.overall_returning!)} of their ${season} production came back in ${season + 1}${own.is_estimated ? ' by our estimate' : ''}${sides ? `: ${sides}` : ''}. That was ${ordinal(rank)} of ${teams.length} FBS teams.`;
}

export interface ReviewReads {
    log: readonly ReviewLogRow[]; excitement: readonly ReviewExcitementRow[]; summaries: readonly ReviewSummaryRow[];
    /** the season after's returning production and FBS teams; empty for the season being played */
    returning: readonly ReviewReturningRow[]; nextTeams: readonly { team_id: number }[];
}

/** One season's review from every game the team has played; null when it has played none of that season yet. */
export function seasonReview(team: { id: string; name: string }, season: number, current: number, all: readonly TeamGame[], reads: ReviewReads, nameOf: NameOf): SeasonReview | null {
    const own = all.filter((g) => g.season === season);
    if (own.length === 0) return null;
    const done = season < current, games = reviewGames(own, team.id, reads.log, reads.excitement);
    const best = top(games, (g) => g.net), worst = top(games, (g) => g.net === null ? null : -g.net), wildest = top(games, (g) => g.gei);
    const row = reads.summaries.find((r) => String(r.team_id) === team.id), n = reads.summaries.length;
    return {
        season, done, games, record: recordOf(own), best, worst, wildest,
        story: storyOf(team.name, season, done, own, all.filter((g) => g.season === season - 1), nameOf),
        played: playedText(games, best, worst, wildest, nameOf),
        ...unitsOf(row, n), ranked: n, luck: luckText(row, n, done, tally(own)),
        returning: returningText(season, team.id, reads.returning, new Set(reads.nextTeams.map((t) => String(t.team_id)))),
    };
}
