/**
 * College football's daily games ('cfb-daily-games', ACC-2026-0542): four a day, dealt from finished seasons only, so a day deals the same
 * games to everyone. Two come from the playoff committee's rankings and the schedule (whose résumé was ranked higher, and which four teams
 * were on top), two from player seasons (higher or lower, and guess the player). utils/miniGames.ts is the basketball set; the day, the
 * dealer and the name search are its own.
 */
import { shuffled, seeded, type Hint } from './miniGames';
import { emptyMoves, type DoneOf, type MovesOf, type RulesOf } from './playMoves';

/** The committee has ranked teams since 2014; box scores are close to complete from then too. */
export const FIRST_SEASON = 2014;
export interface RankRow { season: number; season_type: number | string; week: number; team_id: number | string; rank: number | null }
export interface GameRow { season: number; week: number; completed: boolean; home_id: number | string; home_points: number | null; away_id: number | string; away_points: number | null }
/** One player's season on every box score, bowls included, as sdv-db's `player_seasons_wide` has it. */
export interface PlayerRow { season: number; player_id: number | string; player_name: string; team_id: number | string; games: number; pass_yards: number | null; pass_td: number | null; rush_yards: number | null; rush_td: number | null; rec_yards: number | null; rec_td: number | null }
/** A team as it was in a season; undefined for one that was not in the FBS then. `name` is ready to print. */
export interface SeasonTeam { name: string; abbr: string; conference: string }
export type TeamIn = (id: string, season: number) => SeasonTeam | undefined;

/** The latest season already over on a day: the title game is played in January. */
export function finishedCfbSeason(day: string): number {
    const [year, month] = day.split('-').map(Number);
    return month >= 2 ? year - 1 : year - 2;
}
const dayNumber = (day: string) => Date.parse(day) / 864e5;

// The committee's rankings
/** One ranking, best team first. It has seen every game of the weeks before `week`; the last of a season has seen them all but the bowls. */
export interface Ranking { season: number; week: number; final: boolean; ids: string[] }
/** Every ranking of the finished seasons, oldest first. The last is filed under the postseason in some seasons, once twice over (2014). */
export function committeeRankings(rows: readonly RankRow[], through: number): Ranking[] {
    const byRanking = new Map<number, RankRow[]>();
    for (const r of rows) {
        if (!Number.isInteger(r.season) || r.season > through || r.season < FIRST_SEASON
            || ![2, 3].includes(Number(r.season_type)) || !Number.isInteger(r.week) || r.week < 1 || r.week >= 100) continue;
        const at = r.season * 1000 + Number(r.season_type) * 100 + Number(r.week);
        byRanking.set(at, [...(byRanking.get(at) ?? []), r]);
    }
    const out: Ranking[] = [];
    const polls = [...byRanking].sort(([a], [b]) => a - b);
    for (const [i, [, list]] of polls.entries()) {
        const { season } = list[0], last = out.at(-1);
        const ranked = list.filter(r => r.rank !== null).sort((a, b) => a.rank! - b.rank!);
        if (ranked.length !== RANKED || ranked.some((r, index) => r.rank !== index + 1)) continue;
        const ids = ranked.map(r => String(r.team_id));
        if (new Set(ids).size !== RANKED || ids.some(id => !/^[1-9]\d*$/.test(id))) continue;
        // A damaged final poll cannot promote an earlier ranking to final.
        const final = polls[i + 1]?.[1][0].season !== season;
        if (last?.season === season && last.ids.join() === ids.join()) {
            last.final = final;
            continue;
        }
        out.push({ season, week: Number(list[0].season_type) === 3 ? Infinity : Number(list[0].week), final, ids });
    }
    return out;
}
/** The day's two rankings, from different seasons: each game walks its own shuffled list, so a ranking is a long time coming back. */
export function rankingsOf(day: string, rows: readonly RankRow[]): { resume: Ranking; four: Ranking } | null {
    const through = finishedCfbSeason(day), all = committeeRankings(rows, through).filter((r) => r.ids.length >= RANKED);
    if (new Set(all.map((r) => r.season)).size < 2) return null;
    const at = dayNumber(day), one = shuffled(all, seeded(`cfb resume ${through}`)), two = shuffled(all, seeded(`cfb four ${through}`)), resume = one[at % one.length];
    let i = at;
    while (two[i % two.length].season === resume.season) i++;
    return { resume, four: two[i % two.length] };
}
const RANKED = 25;
export const rankingLabel = (r: { season: number; week: number | null }) => (r.week === null ? `The committee's final ranking of ${r.season}` : `The committee's ranking after week ${r.week} of ${r.season}`);

/** What a team had done when the committee ranked it. `best` and `worst` are the opponent's place in that ranking, 0 for an unranked one. */
export interface Resume { won: number; lost: number; rankedWon: number; rankedLost: number; best: number | null; worst: number | null; scored: number; allowed: number; /** its FBS opponents' share of wins in their other games */ opponents: number | null }
/** Every team's games before a ranking, as [opponent, points, their points]. */
function played(ranking: Ranking, games: readonly GameRow[]): Map<string, [string, number, number][]> {
    const by = new Map<string, [string, number, number][]>();
    for (const g of games) {
        if (g.season !== ranking.season || g.completed !== true || !Number.isInteger(g.week) || g.week < 1 || g.week >= ranking.week) continue;
        if (g.home_points === null || g.away_points === null || g.home_points === g.away_points
            || !Number.isSafeInteger(g.home_points) || !Number.isSafeInteger(g.away_points)
            || g.home_points < 0 || g.away_points < 0 || String(g.home_id) === String(g.away_id)) continue;
        const [h, a] = [String(g.home_id), String(g.away_id)];
        by.set(h, [...(by.get(h) ?? []), [a, g.home_points, g.away_points]]);
        by.set(a, [...(by.get(a) ?? []), [h, g.away_points, g.home_points]]);
    }
    return by;
}
function resumeOf(id: string, ranking: Ranking, by: ReadonlyMap<string, [string, number, number][]>, teamIn: TeamIn): Resume | null {
    const games = by.get(id) ?? [];
    if (!games.length) return null;
    const rank = (o: string) => ranking.ids.indexOf(o) + 1, wins = games.filter(([, us, them]) => us > them).map(([o]) => rank(o)), losses = games.filter(([, us, them]) => us < them).map(([o]) => rank(o));
    const place = (r: number) => r || 99; // an unranked opponent comes after every ranked one
    // the opponents' other games; one from outside the FBS has only its FBS games here, so it says nothing
    const others = games.filter(([o]) => teamIn(o, ranking.season)).flatMap(([o]) => (by.get(o) ?? []).filter(([x]) => x !== id));
    return {
        won: wins.length, lost: losses.length, rankedWon: wins.filter((r) => r > 0).length, rankedLost: losses.filter((r) => r > 0).length,
        best: wins.length ? wins.reduce((a, b) => (place(b) < place(a) ? b : a)) : null, worst: losses.length ? losses.reduce((a, b) => (place(b) > place(a) ? b : a)) : null,
        scored: games.reduce((s, g) => s + g[1], 0) / games.length, allowed: games.reduce((s, g) => s + g[2], 0) / games.length,
        opponents: others.length ? others.filter(([, us, them]) => us > them).length / others.length : null,
    };
}

// Blind résumé
export interface ResumeSide { name: string; rank: number; resume: Resume }
/** `week` is the last one the ranking had seen, null for a season's final ranking. */
export interface ResumeGame { season: number; week: number | null; pairs: [ResumeSide, ResumeSide][] }
export const RESUMES = 5;
/** Two teams this far apart are a question: next to each other is a coin toss, further and one record says it. */
const APART = [2, 8] as const;
const seenWeek = (r: Ranking) => (r.final ? null : r.week - 1);
function resumeGame(day: string, ranking: Ranking, games: readonly GameRow[], teamIn: TeamIn): ResumeGame | null {
    const random = seeded(`cfb resume ${day}`), by = played(ranking, games), left = shuffled(ranking.ids.slice(0, RANKED).map((_, i) => i), random), pairs: ResumeGame['pairs'] = [];
    const side = (i: number): ResumeSide | null => {
        const team = teamIn(ranking.ids[i], ranking.season), resume = resumeOf(ranking.ids[i], ranking, by, teamIn);
        return team && resume ? { name: team.name, rank: i + 1, resume } : null;
    };
    while (left.length > 1 && pairs.length < RESUMES) {
        const a = left.shift()!, at = left.findIndex((b) => Math.abs(a - b) >= APART[0] && Math.abs(a - b) <= APART[1]);
        if (at < 0) continue;
        const [x, y] = [side(a), side(left.splice(at, 1)[0])];
        if (x && y) pairs.push([x, y]);
    }
    return pairs.length === RESUMES ? { season: ranking.season, week: seenWeek(ranking), pairs } : null;
}
/** Which of a pair the committee had higher. */
export const higherRanked = (pair: ResumeGame['pairs'][number]) => (pair[0].rank < pair[1].rank ? 0 : 1);

// Pick the top four
export interface FourTeam { id: string; name: string; conference: string; won: number; lost: number; rankedWon: number; rankedLost: number; rank: number }
export interface FourGame { season: number; week: number | null; teams: FourTeam[] }
export const PICKS = 4;
const FIELD = 12;
function fourGame(day: string, ranking: Ranking, games: readonly GameRow[], teamIn: TeamIn): FourGame | null {
    const by = played(ranking, games);
    const teams = ranking.ids.slice(0, FIELD).flatMap((id, i): FourTeam[] => {
        const team = teamIn(id, ranking.season), r = resumeOf(id, ranking, by, teamIn);
        return team && r ? [{ id, name: team.name, conference: team.conference, won: r.won, lost: r.lost, rankedWon: r.rankedWon, rankedLost: r.rankedLost, rank: i + 1 }] : [];
    });
    return teams.length === FIELD ? { season: ranking.season, week: seenWeek(ranking), teams: shuffled(teams, seeded(`cfb four ${day}`)) } : null;
}

// Higher or lower
const STATS = { pass_yards: { name: 'passing yards', known: 3000 }, rush_yards: { name: 'rushing yards', known: 1000 }, rec_yards: { name: 'receiving yards', known: 1000 } } as const;
export type YardStat = keyof typeof STATS;
export const YARD_STATS = Object.keys(STATS) as YardStat[];
/** Yards a season needs in a stat to be dealt at all: what the page's three reads ask for. */
export const yardsFloor = (stat: YardStat) => STATS[stat].known;
export const yardsName = (stat: YardStat) => STATS[stat].name;
export interface ChainSeason { name: string; team: string; season: number; games: number; value: number }
/** One stat a day: a season to start from and ten more, each against the one before it. */
export interface HigherGame { stat: YardStat; chain: ChainSeason[] }
export const QUESTIONS = 10;
function higherGame(day: string, rows: readonly PlayerRow[], teamIn: TeamIn): HigherGame | null {
    const random = seeded(`cfb higher ${day}`), stat = YARD_STATS[Math.floor(random() * YARD_STATS.length)], chain: ChainSeason[] = [], used = new Set<string>();
    for (const r of shuffled(rows.filter((x) => (x[stat] ?? 0) >= STATS[stat].known), random)) {
        const value = r[stat]!, before = chain.at(-1), team = teamIn(String(r.team_id), r.season);
        // the same player twice, or two seasons within 5% of each other, is no question
        if (!team || used.has(String(r.player_id)) || (before && Math.abs(value - before.value) < 0.05 * before.value)) continue;
        used.add(String(r.player_id));
        chain.push({ name: r.player_name, team: team.name, season: r.season, games: r.games, value });
        if (chain.length === QUESTIONS + 1) return { stat, chain };
    }
    return null;
}
export const isHigher = (g: HigherGame, question: number) => g.chain[question + 1].value > g.chain[question].value;

// Guess the player
const ROLES = [['pass_yards', 'Passing', 3500], ['rush_yards', 'Rushing', 1300], ['rec_yards', 'Receiving', 1100]] as const;
export interface GuessPlayer { name: string; season: number; team: string; conference: string; role: string; yards: number; tds: number }
export interface GuessGame { first: number; last: number; players: GuessPlayer[]; answer: number }
export const GUESSES = 8;
export const GUESS_FLOORS = 'at least 3,500 passing, 1,300 rushing or 1,100 receiving yards';
const SEASONS_BACK = 10;
/** Everyone with a big season in the last ten, each by the biggest. The answer walks a shuffled list: nobody is it twice until all have been. */
function guessGame(day: string, through: number, rows: readonly PlayerRow[], teamIn: TeamIn): GuessGame | null {
    const best = new Map<string, GuessPlayer & { id: string }>();
    for (const r of rows) {
        const role = ROLES.find(([stat, , floor]) => (r[stat] ?? 0) >= floor), team = teamIn(String(r.team_id), r.season), id = String(r.player_id);
        if (!role || !team || r.season <= through - SEASONS_BACK) continue;
        const p = { id, name: r.player_name, season: r.season, team: team.abbr, conference: SHORT[team.conference] ?? team.conference, role: role[1], yards: (r.pass_yards ?? 0) + (r.rush_yards ?? 0) + (r.rec_yards ?? 0), tds: (r.pass_td ?? 0) + (r.rush_td ?? 0) + (r.rec_td ?? 0) }, held = best.get(id);
        if (!held || p.yards > held.yards || (p.yards === held.yards && p.season > held.season)) best.set(id, p);
    }
    const players = [...best.values()].sort((a, b) => Number(a.id) - Number(b.id)).map(({ id: _, ...p }) => p);
    if (players.length < 50) return null;
    const order = shuffled(players.map((_, i) => i), seeded(`cfb player ${through}`));
    return { first: through - SEASONS_BACK + 1, last: through, players, answer: order[dayNumber(day) % order.length] };
}
/** The conferences too long for a square on a phone. */
const SHORT: Record<string, string> = { 'American Athletic': 'American', 'Conference USA': 'C-USA', 'FBS Independents': 'Independent', 'Mid-American': 'MAC', 'Mountain West': 'Mtn West' };
/** What a guess tells: each of its facts against the answer's. */
export function guessHints(guess: GuessPlayer, answer: GuessPlayer): Hint[] {
    const same = (label: string, key: 'team' | 'conference' | 'role'): Hint => ({ label, value: guess[key], match: guess[key] === answer[key] ? 'yes' : 'no', go: null });
    const near = (label: string, key: 'season' | 'yards' | 'tds', margin: number): Hint => {
        const [a, b] = [guess[key], answer[key]];
        return { label, value: key === 'yards' ? a.toLocaleString('en-US') : String(a), match: a === b ? 'yes' : Math.abs(a - b) <= margin ? 'close' : 'no', go: a === b ? null : b > a ? 'higher' : 'lower' };
    };
    return [near('Season', 'season', 1), same('Team', 'team'), same('Conference', 'conference'), same('Most yards', 'role'), near('Total yards', 'yards', 300), near('Total TDs', 'tds', 3)];
}

export interface DailyGames { resume: ResumeGame | null; higher: HigherGame | null; player: GuessGame | null; four: FourGame | null }
/** A day's four games; one its rows can't deal is null. `games` holds both rankings' seasons. */
export function dailyGames(day: string, rankings: { resume: Ranking; four: Ranking } | null, games: readonly GameRow[], players: readonly PlayerRow[], teamIn: TeamIn): DailyGames {
    // the rows' own order is the API's: the draws need one that doesn't change
    const through = finishedCfbSeason(day), rows = players.filter((r) => r.season >= FIRST_SEASON && r.season <= through).sort((a, b) => a.season - b.season || Number(a.player_id) - Number(b.player_id));
    return { resume: rankings && resumeGame(day, rankings.resume, games, teamIn), higher: higherGame(day, rows, teamIn), player: guessGame(day, through, rows, teamIn), four: rankings && fourGame(day, rankings.four, games, teamIn) };
}

// Playing
export const DAILY_GAMES = [{ key: 'resume', label: 'Blind résumé' }, { key: 'higher', label: 'Higher or lower' }, { key: 'player', label: 'Guess the player' }, { key: 'four', label: 'Pick the top four' }] as const;
export type DailyKey = (typeof DAILY_GAMES)[number]['key'];
/** Which move may follow which, in the day's games. */
export function dailyRules({ resume, higher, player, four }: DailyGames): RulesOf<DailyKey> {
    return {
        resume: (move, before) => !!resume && move < 2 && before.length < resume.pairs.length,
        higher: (move, before) => !!higher && move < 2 && before.length < QUESTIONS,
        player: (move, before) => !!player && move < player.players.length && before.length < GUESSES && !before.includes(move) && !before.includes(player.answer),
        four: (move, before) => !!four && move < four.teams.length && before.length < PICKS && !before.includes(move),
    };
}
export const noDailyMoves = (): MovesOf<DailyKey> => emptyMoves(dailyRules({ resume: null, higher: null, player: null, four: null }));
/** Each finished game's one-line result; null while it is still on. */
export function dailyResults({ resume, higher, player, four }: DailyGames, moves: MovesOf<DailyKey>): DoneOf<DailyKey> {
    const found = !!player && moves.player.includes(player.answer);
    return {
        resume: resume && moves.resume.length >= resume.pairs.length ? `${moves.resume.filter((m, i) => m === higherRanked(resume.pairs[i])).length}/${resume.pairs.length}` : null,
        higher: higher && moves.higher.length >= QUESTIONS ? `${moves.higher.filter((m, i) => (m === 1) === isHigher(higher, i)).length}/${QUESTIONS}` : null,
        player: player && (found || moves.player.length >= GUESSES) ? `${found ? moves.player.length : 'X'}/${GUESSES}` : null,
        four: four && moves.four.length >= PICKS ? `${moves.four.filter((m) => four.teams[m].rank <= PICKS).length}/${PICKS}` : null,
    };
}
