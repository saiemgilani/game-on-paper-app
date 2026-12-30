/**
 * Every College Football Playoff bracket, for /playoff/history ('cfb-playoff-history'), and the records read off them: by seed, by
 * school, by conference, and the upsets. The finished ones are static/cfp-brackets.json (python/tools/build_cfp_history.py); later
 * seasons are rows of cfb.schedule, whose ranks are the seeds once the bracket is set. Pure: resources/cfpHistory.ts reads.
 */
import FINISHED from '../static/cfp-brackets.json' with { type: 'json' };
import { cfpFieldSize, cfpOpening, type BracketSlot } from './playoff';
import { cleanNote, type ScheduleRow } from './teamGames';

export type CfpRound = 'first' | 'second' | 'quarterfinal' | 'semifinal' | 'final';
export interface CfpTeam { id: string; name: string; conference: string | null; seed: number; points: number | null }
export interface CfpGame {
    season: number;
    round: CfpRound;
    gameId: string;
    /** the Eastern day */
    date: string;
    note: string | null;
    /** the better seed first */
    teams: CfpTeam[];
}

export const CFP_FIRST_SEASON = 2014;
/** The first season of the twelve-team field: four before it. */
export const CFP_TWELVE_FROM = 2024;
/** Teams in a season's playoff. */
export const cfpSize = (season: number): 4 | 12 | 24 => (season < CFP_TWELVE_FROM ? 4 : cfpFieldSize(season));
/** The last season kept in the repository; every later one is read. */
export const CFP_LAST_KEPT = Math.max(...FINISHED.map((g) => g.season));
export const finishedGames = (): CfpGame[] => FINISHED as CfpGame[];

export const ROUND_NAMES: Record<CfpRound, string> = {
    first: 'First Round', second: 'Second Round', quarterfinal: 'Quarterfinals', semifinal: 'Semifinals', final: 'National Championship',
};
/** A field's rounds in order: only 24 teams have a second one, and four start with the semifinals. */
export function roundsOf(teams: number): CfpRound[] {
    const last: CfpRound[] = ['semifinal', 'final'];
    return teams === 4 ? last : ['first', ...(teams === 24 ? ['second' as const] : []), 'quarterfinal', ...last];
}

export type CfpScheduleRow = Pick<ScheduleRow, 'game_id' | 'season' | 'start_date' | 'completed' | 'home_id' | 'home_team' | 'home_points'
    | 'home_rank' | 'away_id' | 'away_team' | 'away_points' | 'away_rank' | 'notes'> & { home_conference: string | null; away_conference: string | null };

function roundOf(note: string): CfpRound | null {
    if (!/college football playoff|\bCFP\b/i.test(note)) return null;
    if (/first round/i.test(note)) return 'first';
    if (/second round/i.test(note)) return 'second';
    if (/quarterfinal/i.test(note)) return 'quarterfinal';
    if (/semifinal/i.test(note)) return 'semifinal';
    return /national championship/i.test(note) ? 'final' : null;
}

const eastern = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
/** The playoff games among a season's schedule rows. A game whose teams are not both set yet has a blank rank and is left out. */
export function scheduleGames(rows: readonly CfpScheduleRow[]): CfpGame[] {
    const seen = new Set<string>();
    return rows.flatMap((r): CfpGame[] => {
        const round = roundOf(r.notes ?? '');
        const id = String(r.game_id);
        if (!round || seen.has(id) || !r.start_date) return [];
        const side = (s: 'home' | 'away'): CfpTeam | null => {
            const seed = Number(r[`${s}_rank`] ?? 0);
            return seed >= 1 && seed <= cfpSize(Number(r.season)) && r[`${s}_id`] !== null
                ? { id: String(r[`${s}_id`]), name: r[`${s}_team`] ?? '', conference: r[`${s}_conference`], seed, points: r.completed ? Number(r[`${s}_points`]) : null }
                : null;
        };
        const teams = [side('home'), side('away')].filter((t) => t !== null);
        if (teams.length < 2) return [];
        seen.add(id);
        const at = /Z$|[+-]\d\d:?\d\d$/.test(r.start_date) ? r.start_date : `${r.start_date}Z`;
        return [{ season: Number(r.season), round, gameId: id, date: eastern.format(new Date(at)), note: r.notes ?? null, teams: teams.sort((a, b) => a.seed - b.seed) }];
    });
}

export const winnerOf = (g: CfpGame): CfpTeam | null => {
    const [a, b] = g.teams;
    if (a.points === null || b.points === null || a.points === b.points) return null;
    return a.points > b.points ? a : b;
};
const loserOf = (g: CfpGame): CfpTeam => g.teams.find((t) => t !== winnerOf(g))!;

type Slot = (BracketSlot & { text: string; won: boolean }) | { seed?: number; label: string };
export interface HistoryBracket { rounds: { name: string; games: [Slot, Slot][] }[]; champion: CfpTeam | null; field: CfpTeam[] }

const FOUR: [number, number][] = [[1, 4], [2, 3]];

/** One season's bracket, each game beside the ones that feed it. A game not played yet shows who can reach it. */
export function historyBracket(games: readonly CfpGame[], season: number): HistoryBracket | null {
    const mine = games.filter((g) => g.season === season);
    if (!mine.length) return null;
    const size = cfpSize(season);
    // the first-round games and the bye beside each, top to bottom
    const opening = size === 4 ? null : cfpOpening(size);
    const field = new Map<number, CfpTeam>();
    for (const g of mine) for (const t of g.teams) field.set(t.seed, t);
    // the seeds that can reach each game of a round, top to bottom
    const reach: [number[], number[]][][] = opening
        ? [opening.map(({ first: [a, b] }) => [[a], [b]]), opening.map(({ bye, first }) => [[bye], first])]
        : [FOUR.map(([a, b]) => [[a], [b]])];
    while (reach.at(-1)!.length > 1) {
        const last = reach.at(-1)!;
        reach.push(Array.from({ length: last.length / 2 }, (_, i) => [last[2 * i].flat(), last[2 * i + 1].flat()]));
    }
    const names = roundsOf(size);
    // the seeds still able to reach a slot: a finished game leaves one
    const won = new Set(mine.flatMap((g) => { const w = winnerOf(g); return w ? [`${g.round}:${w.seed}`] : []; }));
    const beaten = new Set(mine.flatMap((g) => (winnerOf(g) ? [loserOf(g).seed] : [])));
    const slot = (round: CfpRound, seeds: number[], game: CfpGame | undefined): Slot => {
        const team = game?.teams.find((t) => seeds.includes(t.seed));
        if (team) {
            const over = winnerOf(game!) !== null;
            return { seed: team.seed, teamId: team.id, pct: 0, text: over ? String(team.points) : '', won: won.has(`${round}:${team.seed}`) };
        }
        const left = seeds.filter((s) => !beaten.has(s)).sort((a, b) => a - b);
        const one = left.length === 1 ? field.get(left[0]) : undefined;
        // half of a 24-team bracket is too many seeds to list
        if (left.length > 8) return { label: 'Semifinal winner' };
        return one ? { seed: one.seed, teamId: one.id, pct: 0, text: '', won: false } : { label: `Seed ${left.slice(0, -1).join(', ')}${left.length > 1 ? ' or ' : ''}${left.at(-1)}` };
    };
    const rounds = reach.map((round, r) => ({
        name: ROUND_NAMES[names[r]],
        games: round.map(([a, b]): [Slot, Slot] => {
            const game = mine.find((g) => g.round === names[r] && g.teams.every((t) => a.includes(t.seed) || b.includes(t.seed)));
            return [slot(names[r], a, game), slot(names[r], b, game)];
        }),
    }));
    const final = mine.find((g) => g.round === 'final');
    return { rounds, champion: final ? winnerOf(final) : null, field: [...field.values()].sort((a, b) => a.seed - b.seed) };
}

export interface CfpLine { key: string; name: string; fields: number; wins: number; losses: number; finals: number; titles: number; last: number }
export interface CfpUpset { game: CfpGame; winner: CfpTeam; loser: CfpTeam; gap: number }
export interface CfpRecords {
    seeds: CfpLine[]; schools: CfpLine[]; conferences: CfpLine[]; upsets: CfpUpset[];
    /** finished games, and how many the better seed won */
    played: number; chalk: number;
    /** teams that skipped the first round, in their first game */
    byes: { wins: number; losses: number };
}

const byRecord = (a: CfpLine, b: CfpLine) => b.titles - a.titles || b.wins - a.wins || a.losses - b.losses || b.fields - a.fields || a.name.localeCompare(b.name);

export function cfpRecords(games: readonly CfpGame[]): CfpRecords {
    const lines = { seeds: new Map<string, CfpLine>(), schools: new Map<string, CfpLine>(), conferences: new Map<string, CfpLine>() };
    const counted = new Set<string>();
    const add = (map: Map<string, CfpLine>, key: string, name: string, g: CfpGame, t: CfpTeam) => {
        const line = map.get(key) ?? { key, name, fields: 0, wins: 0, losses: 0, finals: 0, titles: 0, last: 0 };
        map.set(key, line);
        const once = `${g.season}:${t.id}`;
        if (!counted.has(once)) line.fields++;
        // a school's newest name stands for all its seasons
        if (g.season >= line.last) { line.last = g.season; line.name = name; }
        if (g.round === 'final') line.finals++;
        const w = winnerOf(g);
        if (!w) return;
        if (w === t) line.wins++; else line.losses++;
        if (g.round === 'final' && w === t) line.titles++;
    };
    const byes = { wins: 0, losses: 0 };
    let played = 0, chalk = 0;
    const upsets: CfpUpset[] = [];
    for (const g of games) {
        for (const t of g.teams) {
            add(lines.seeds, String(t.seed), String(t.seed), g, t);
            add(lines.schools, t.id, t.name, g, t);
            const conference = t.conference === 'FBS Independents' ? 'Independent' : t.conference ?? 'Unknown';
            add(lines.conferences, conference, conference, g, t);
            counted.add(`${g.season}:${t.id}`);
        }
        const w = winnerOf(g);
        if (!w) continue;
        played++;
        const loser = loserOf(g);
        if (w.seed < loser.seed) chalk++; else upsets.push({ game: g, winner: w, loser, gap: w.seed - loser.seed });
        if (g.round === (cfpSize(g.season) === 24 ? 'second' : 'quarterfinal')) { if (g.teams[0] === w) byes.wins++; else byes.losses++; }
    }
    return {
        seeds: [...lines.seeds.values()].sort((a, b) => Number(a.key) - Number(b.key)),
        schools: [...lines.schools.values()].sort(byRecord),
        conferences: [...lines.conferences.values()].sort(byRecord),
        upsets: upsets.sort((a, b) => b.gap - a.gap || b.game.season - a.game.season || b.game.date.localeCompare(a.game.date)),
        played, chalk, byes,
    };
}

/** What a game is called: its bowl where the note names one, else its round. */
export function gameName(g: CfpGame): string {
    const bowl = cleanNote(g.note)?.match(/(?:at the )?((?:[A-Z][\w.&'-]* )+Bowl)/)?.[1];
    const round = g.round === 'final' ? ROUND_NAMES.final : { first: 'First Round', second: 'Second Round', quarterfinal: 'Quarterfinal', semifinal: 'Semifinal' }[g.round];
    return bowl ? `${round}, ${bowl}` : round;
}
