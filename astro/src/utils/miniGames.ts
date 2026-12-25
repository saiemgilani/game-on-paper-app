/**
 * The daily mini games ('bball-mini-games', ACC-2026-0542): four games a day a league, dealt from its players' regular-season averages.
 * A day deals the same games to everyone: every draw comes from a generator seeded with the league, the game and the day, over seasons
 * that are finished, so nothing changes while the day is on. The rules the page plays by are here too.
 */
import { foldText } from '../nba/format';

export type PlayLeague = 'nba' | 'wnba';
/** One player's regular season as `player_stats_base` has it (totals; a traded player has one row, under the season's last team). */
export interface SeasonRow { season: number; player_id: number; player_name: string; team_id: number; gp: number; min: number; pts: number; reb: number; ast: number; stl: number; blk: number; fg3_m: number }
export interface BioRow { player_id: number; player_height_inches: number | null; draft_year: string | null }
/** A team as it was in a season; `key` is its franchise's, the same through moves and renames. */
export interface PlayTeam { key: number; abbr: string; name: string }
export type TeamOf = (teamId: number, season: number) => PlayTeam | undefined;

export const STATS = ['pts', 'reb', 'ast', 'stl', 'blk'] as const;
export type Stat = (typeof STATS)[number];
export const STAT_NAMES: Record<Stat | 'fg3_m', string> = { pts: 'points', reb: 'rebounds', ast: 'assists', stl: 'steals', blk: 'blocks', fg3_m: 'threes' };

/** What differs between the leagues: games a season must have to count, minutes a game for a regular, the month a season is over, the grid's marks. */
const RULES: Record<PlayLeague, { games: number; regular: number; minutes: number; done: number; answers: number; marks: [Stat | 'fg3_m', number][] }> = {
    nba: { games: 20, regular: 41, minutes: 24, done: 7, answers: 3, marks: [['pts', 20], ['pts', 25], ['reb', 10], ['ast', 7], ['stl', 1.5], ['blk', 1.5], ['fg3_m', 2.5]] },
    wnba: { games: 15, regular: 20, minutes: 24, done: 11, answers: 2, marks: [['pts', 15], ['pts', 18], ['reb', 8], ['ast', 5], ['stl', 1.5], ['blk', 1.5], ['fg3_m', 2]] },
};
/** Games a season needs before any game uses it. */
export const gamesFloor = (league: PlayLeague) => RULES[league].games;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Days before today that still open. */
export const DAYS_BACK = 30;
const eastern = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
export const today = (now: Date) => eastern.format(now);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** The day asked for: today without one, and for a link older than DAYS_BACK; null for a day still to come or no day at all. */
export function parseDay(raw: string | null, now: Date): string | null {
    const last = today(now);
    if (raw === null) return last;
    if (!DAY.test(raw) || Number.isNaN(Date.parse(raw)) || addDays(raw, 0) !== raw) return null;
    return raw > last ? null : raw < addDays(last, -DAYS_BACK) ? last : raw;
}
/** Seconds until the next day starts in New York, at least one: how long today's page may be kept. */
export function secondsLeft(now: Date): number {
    const day = today(now);
    let low = now.getTime(), high = low + 26 * 36e5; // a day is at most 25 hours there
    while (high - low > 500) { const mid = (low + high) / 2; if (today(new Date(mid)) === day) low = mid; else high = mid; }
    return Math.max(1, Math.floor((low - now.getTime()) / 1000));
}
/** The latest season (END year) already over on a day. */
export function finishedSeason(league: PlayLeague, day: string): number {
    const [year, month] = day.split('-').map(Number);
    return month >= RULES[league].done ? year : year - 1;
}

/** Numbers in [0, 1) from a text seed (FNV-1a into mulberry32): the same seed always deals the same draws. */
export function seeded(seed: string): () => number {
    let a = 0x811c9dc5;
    for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 0x01000193);
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function shuffled<T>(list: readonly T[], random: () => number): T[] {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
}
const round1 = (v: number) => Math.round(v * 10) / 10;
/** A season's per-game average to the one decimal every game shows and judges by. */
export const average = (r: SeasonRow, stat: Stat | 'fg3_m') => round1(r[stat] / r.gp);

// Mystery player
export interface MysteryPlayer { id: number; name: string; team: string; height: number | null; /** null when the bio doesn't say */ draft: number | 'Undrafted' | null; pts: number; reb: number; ast: number }
export interface Mystery { season: number; players: MysteryPlayer[]; answer: number }
export const MYSTERY_GUESSES = 8;
const HINTS = [['height', 'Height', 2], ['draft', 'Drafted', 2], ['pts', 'PTS', 2], ['reb', 'REB', 1], ['ast', 'AST', 1]] as const;
export interface Hint { label: string; value: string; /** 'close' is within the hint's margin */ match: 'yes' | 'close' | 'no'; /** the mystery player's number is higher or lower than the guess's */ go: 'higher' | 'lower' | null }
const feet = (inches: number) => `${Math.floor(inches / 12)}'${Math.round(inches % 12)}"`;
/** What a guess tells: each of the guess's facts against the mystery player's. */
export function hints(guess: MysteryPlayer, answer: MysteryPlayer): Hint[] {
    return [
        { label: 'Team', value: guess.team, match: guess.team === answer.team ? 'yes' : 'no', go: null },
        ...HINTS.map(([key, label, near]): Hint => {
            const [a, b] = [guess[key], answer[key]];
            const value = a === null ? 'Unknown' : typeof a === 'string' || key === 'draft' ? String(a) : key === 'height' ? feet(a) : a.toFixed(1);
            if (typeof a !== 'number' || typeof b !== 'number') return { label, value, match: a !== null && a === b ? 'yes' : 'no', go: null };
            return { label, value, match: a === b ? 'yes' : Math.abs(a - b) <= near + 1e-9 ? 'close' : 'no', go: a === b ? null : b > a ? 'higher' : 'lower' };
        }),
    ];
}
/** The league's regulars of the last finished season. The answer walks a shuffled list, so nobody comes back until all have been it. */
function mystery(league: PlayLeague, day: string, season: number, rows: readonly SeasonRow[], bios: readonly BioRow[], teamOf: TeamOf): Mystery | null {
    const bio = new Map(bios.map((b) => [Number(b.player_id), b]));
    const players = rows.filter((r) => r.season === season && r.gp >= RULES[league].regular && r.min / r.gp >= RULES[league].minutes).sort((a, b) => a.player_id - b.player_id).map((r): MysteryPlayer => {
        const b = bio.get(r.player_id), draft = Number(b?.draft_year);
        return { id: r.player_id, name: r.player_name, team: teamOf(r.team_id, season)?.abbr ?? '', height: b?.player_height_inches ?? null, draft: draft > 0 ? draft : b?.draft_year === 'Undrafted' ? 'Undrafted' : null, pts: average(r, 'pts'), reb: average(r, 'reb'), ast: average(r, 'ast') };
    });
    if (players.length < 20) return null;
    const order = shuffled(players.map((_, i) => i), seeded(`${league} mystery ${season}`));
    return { season, players, answer: order[(Date.parse(day) / 864e5) % order.length] };
}

// Over or under
export interface OverUnder { name: string; team: string; season: number; stat: Stat; line: number; value: number }
export const OVER_UNDERS = 10;
/** Ten well-known seasons, one a player. A line ends in .5 and sits 5% to 30% off the real average, over as often as under. */
function overUnders(league: PlayLeague, day: string, season: number, rows: readonly SeasonRow[], teamOf: TeamOf): OverUnder[] {
    const random = seeded(`${league} over ${day}`), out: OverUnder[] = [], used = new Set<number>();
    const recent = rows.filter((r) => r.season > season - 15 && r.season <= season && r.gp >= RULES[league].regular);
    const leaders = (['pts', 'pts', 'reb', 'ast'] as const).map((stat) => ({ stat, rows: [...new Set(recent.map((r) => r.season))].sort((a, b) => a - b)
        .flatMap((s) => recent.filter((r) => r.season === s).sort((a, b) => b[stat] / b.gp - a[stat] / a.gp || a.player_id - b.player_id).slice(0, league === 'nba' ? 40 : 20)) }));
    for (let tries = 0; out.length < OVER_UNDERS && tries < 500; tries++) {
        const { stat, rows: from } = leaders[Math.floor(random() * leaders.length)], r = from[Math.floor(random() * from.length)], over = random() < 0.5, off = 0.05 + random() * 0.25;
        if (!r || used.has(r.player_id)) continue;
        const value = average(r, stat), line = Math.floor(value * (over ? 1 - off : 1 + off)) + 0.5;
        if (Math.abs(value - line) < 0.3 || value > line !== over) continue;
        used.add(r.player_id);
        out.push({ name: r.player_name, team: teamOf(r.team_id, r.season)?.name ?? '', season: r.season, stat, line, value });
    }
    return out;
}

// Fill the grid
export interface GridTeam { key: number; abbr: string; name: string }
/** `cells[row * 3 + column]`: index into `names` and the first season that fits, for every player who does. */
export interface Grid { first: number; last: number; games: number; teams: GridTeam[]; marks: { stat: Stat | 'fg3_m'; at: number }[]; names: string[]; cells: [who: number, season: number][][] }
export const GRID_GUESSES = 9;
export const markLabel = (m: { stat: Stat | 'fg3_m'; at: number }) => `${m.at}+ ${STAT_NAMES[m.stat]} a game`;
/** Three teams by three marks: a player fits who averaged the mark in a season they finished with the team. Dealt again until every cell has answers. */
function grid(league: PlayLeague, day: string, season: number, rows: readonly SeasonRow[], teamOf: TeamOf): Grid | null {
    const rule = RULES[league], random = seeded(`${league} grid ${day}`);
    const counted = rows.filter((r) => r.season <= season).map((r) => ({ r, team: teamOf(r.team_id, r.season) })).filter((x) => x.team !== undefined).sort((a, b) => a.r.season - b.r.season || a.r.player_id - b.r.player_id);
    if (!counted.length) return null;
    const seasons = new Map<number, Set<number>>(), now = new Map<number, PlayTeam>();
    for (const { r, team } of counted) { seasons.set(team!.key, (seasons.get(team!.key) ?? new Set()).add(r.season)); if (r.season === season) now.set(team!.key, team!); }
    const teams = [...now.values()].filter((t) => seasons.get(t.key)!.size >= 10).sort((a, b) => a.key - b.key);
    const fits = new Map<string, Map<number, number>>();
    for (const { r, team } of counted) for (const [stat, at] of rule.marks) {
        if (average(r, stat) < at) continue;
        const k = `${team!.key} ${stat} ${at}`, who = fits.get(k) ?? new Map<number, number>();
        if (!who.has(r.player_id)) who.set(r.player_id, r.season);
        fits.set(k, who);
    }
    // one name a player, the latest; two players of one name are told apart by their years
    const players = new Map<number, { name: string; from: number; to: number }>();
    for (const { r } of counted) players.set(r.player_id, { name: r.player_name, from: players.get(r.player_id)?.from ?? r.season, to: r.season });
    const same = new Map<string, number>();
    for (const p of players.values()) same.set(p.name, (same.get(p.name) ?? 0) + 1);
    const names = [...players].map(([id, p]) => ({ id, name: same.get(p.name)! > 1 ? `${p.name} (${p.from} to ${p.to})` : p.name })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id - b.id));
    const at = new Map(names.map((p, i) => [p.id, i]));
    for (let tries = 0; tries < 400; tries++) {
        const three = shuffled(teams, random).slice(0, 3), marks = shuffled(rule.marks, random).filter((m, i, all) => all.findIndex((o) => o[0] === m[0]) === i).slice(0, 3).map(([stat, mark]) => ({ stat, at: mark }));
        const cells = three.flatMap((t) => marks.map((m) => [...(fits.get(`${t.key} ${m.stat} ${m.at}`) ?? [])].map(([id, first]): [number, number] => [at.get(id)!, first])));
        if (three.length === 3 && cells.every((c) => c.length >= rule.answers) && fillable(cells)) return { first: counted[0].r.season, last: season, games: rule.games, teams: three, marks, names: names.map((p) => p.name), cells };
    }
    return null;
}
/** Nine different players can fill it: each cell takes a player no other holds, moving one on where it must (Kuhn's matching). */
export function fillable(cells: readonly (readonly [number, number])[][]): boolean {
    const holds = new Map<number, number>();
    const place = (cell: number, seen: Set<number>): boolean => cells[cell].some(([who]) => {
        if (seen.has(who)) return false;
        seen.add(who);
        const other = holds.get(who);
        if (other !== undefined && !place(other, seen)) return false;
        holds.set(who, cell);
        return true;
    });
    return cells.every((_, i) => place(i, new Set()));
}

// Perfect five
export interface RosterPlayer { name: string; stats: Record<Stat, number> }
export interface Rosters { teams: { name: string; season: number; players: RosterPlayer[] }[]; /** the most five picks can add up to, in points of 500 */ best: number; tops: Record<Stat, number> }
/** Five teams' eight busiest players, one team at a time: one player from each, each for a different stat. */
function rosters(league: PlayLeague, day: string, season: number, rows: readonly SeasonRow[], teamOf: TeamOf): Rosters | null {
    const random = seeded(`${league} five ${day}`), sides = new Map<string, SeasonRow[]>();
    for (const r of rows) if (r.season <= season && r.season > season - 20) sides.set(`${r.season} ${r.team_id}`, [...(sides.get(`${r.season} ${r.team_id}`) ?? []), r]);
    const full = [...sides].filter(([, p]) => p.length >= 8).sort(([a], [b]) => (a < b ? -1 : 1));
    const teams: Rosters['teams'] = [], used = new Set<number>();
    for (const [, p] of shuffled(full, random)) {
        const team = teamOf(p[0].team_id, p[0].season);
        if (!team || used.has(team.key)) continue;
        used.add(team.key);
        const eight = [...p].sort((a, b) => b.min - a.min || a.player_id - b.player_id).slice(0, 8);
        teams.push({ name: team.name, season: p[0].season, players: shuffled(eight, random).map((r) => ({ name: r.player_name, stats: Object.fromEntries(STATS.map((s) => [s, average(r, s)])) as Record<Stat, number> })) });
        if (teams.length === 5) break;
    }
    if (teams.length < 5) return null;
    const top = (t: Rosters['teams'][number], s: Stat) => Math.max(...t.players.map((p) => p.stats[s]));
    const tops = Object.fromEntries(STATS.map((s) => [s, Math.max(...teams.map((t) => top(t, s)))])) as Record<Stat, number>;
    const most = (i: number, left: readonly Stat[]): number => (i === teams.length ? 0 : Math.max(...left.map((s) => pickPoints(top(teams[i], s), s, tops) + most(i + 1, left.filter((o) => o !== s)))));
    return { teams, tops, best: most(0, STATS) };
}
/** A pick's points: 100 for the best average in that stat on any of the five teams, and in proportion below it. */
export const pickPoints = (value: number, stat: Stat, tops: Record<Stat, number>) => (tops[stat] > 0 ? Math.round((100 * value) / tops[stat]) : 0);

export interface MiniGames { mystery: Mystery | null; overUnder: OverUnder[]; grid: Grid | null; five: Rosters | null }
/** A day's four games; a game its rows can't deal is null, or empty. */
export function miniGames(league: PlayLeague, day: string, all: readonly SeasonRow[], bios: readonly BioRow[], teamOf: TeamOf): MiniGames {
    const season = finishedSeason(league, day), rows = all.filter((r) => r.gp >= RULES[league].games);
    return { mystery: mystery(league, day, season, rows, bios, teamOf), overUnder: overUnders(league, day, season, rows, teamOf), grid: grid(league, day, season, rows, teamOf), five: rosters(league, day, season, rows, teamOf) };
}

/** Up to `most` names holding every word typed, accents aside, the ones that start with it first. */
export function findNames(names: readonly string[], typed: string, most = 8): number[] {
    const words = foldText(typed).split(/\s+/).filter(Boolean);
    if (words.join('').length < 2) return [];
    const hits = names.map((name, i) => ({ i, name: foldText(name) })).filter(({ name }) => words.every((w) => name.includes(w)));
    const starts = (name: string) => (name.split(/[\s-]+/).some((part) => part.startsWith(words[0])) ? 0 : 1);
    return hits.sort((a, b) => starts(a.name) - starts(b.name) || a.i - b.i).slice(0, most).map((h) => h.i);
}

// Playing: a game is the list of its moves
export const GAMES = [{ key: 'mystery', label: 'Mystery player' }, { key: 'overUnder', label: 'Over or under' }, { key: 'grid', label: 'Fill the grid' }, { key: 'five', label: 'Perfect five' }] as const;
export type GameKey = (typeof GAMES)[number]['key'];
export type Moves = Record<GameKey, number[]>;
export const noMoves = (): Moves => ({ mystery: [], overUnder: [], grid: [], five: [] });
/** The moves a browser kept, up to the first one the day's games don't allow. */
export function readMoves(games: MiniGames, saved: string | null): Moves {
    let from: unknown;
    try { from = JSON.parse(saved ?? ''); } catch { return noMoves(); }
    const { mystery: m, overUnder: o, grid: g, five: f } = games;
    const legal: Record<GameKey, (move: number, before: number[]) => boolean> = {
        mystery: (move, before) => !!m && move < m.players.length && before.length < MYSTERY_GUESSES && !before.includes(move) && !before.includes(m.answer),
        overUnder: (move, before) => move < 2 && before.length < o.length,
        grid: (move, before) => {
            if (!g || move >= 9 * g.names.length || before.length >= GRID_GUESSES || before.includes(move)) return false;
            const held = before.filter((b) => gridFit(g, b));
            return !held.some((b) => Math.floor(b / g.names.length) === Math.floor(move / g.names.length) || b % g.names.length === move % g.names.length);
        },
        five: (move, before) => !!f && before.length < f.teams.length && move < 5 * f.teams[before.length].players.length && !before.some((b) => b % 5 === move % 5),
    };
    return Object.fromEntries(GAMES.map(({ key }) => {
        const list: unknown = from && typeof from === 'object' ? (from as Record<string, unknown>)[key] : null, kept: number[] = [];
        for (const move of Array.isArray(list) ? list : []) { if (!Number.isInteger(move) || move < 0 || !legal[key](move, kept)) break; kept.push(move); }
        return [key, kept];
    })) as Moves;
}
/**
 * A move on top of what the browser holds by now, which another tab may have added to. `record` is what to keep: only this game's moves
 * change in it, so a game the page couldn't deal keeps its own. It is null, and nothing is added, when the game has moved on from what the
 * reader was shown, or the move isn't allowed.
 */
export function addMove(games: MiniGames, saved: string | null, shown: Moves, game: GameKey, move: number): { moves: Moves; record: string | null } {
    const now = readMoves(games, saved);
    if (now[game].join() !== shown[game].join()) return { moves: now, record: null };
    let kept: unknown;
    try { kept = JSON.parse(saved ?? ''); } catch { /* nothing kept yet */ }
    const record = JSON.stringify({ ...noMoves(), ...(kept && typeof kept === 'object' ? kept : {}), [game]: [...now[game], move] }), moves = readMoves(games, record);
    return moves[game].length > now[game].length ? { moves, record } : { moves: now, record: null };
}
const gridFit = (g: Grid, move: number) => g.cells[Math.floor(move / g.names.length)].some(([who]) => who === move % g.names.length);
/** Each finished game's one-line result; null while it is still on. */
export function summaries({ mystery: m, overUnder: o, grid: g, five: f }: MiniGames, moves: Moves): Record<GameKey, string | null> {
    const found = m ? moves.mystery.includes(m.answer) : false;
    return {
        mystery: m && (found || moves.mystery.length >= MYSTERY_GUESSES) ? `${found ? moves.mystery.length : 'X'}/${MYSTERY_GUESSES}` : null,
        overUnder: o.length && moves.overUnder.length >= o.length ? `${moves.overUnder.filter((v, i) => (o[i].value > o[i].line) === (v === 1)).length}/${o.length}` : null,
        grid: g && moves.grid.length >= GRID_GUESSES ? `${moves.grid.filter((v) => gridFit(g, v)).length}/9` : null,
        five: f && moves.five.length >= f.teams.length ? `${moves.five.reduce((s, v, i) => s + pickPoints(f.teams[i].players[Math.floor(v / 5)].stats[STATS[v % 5]], STATS[v % 5], f.tops), 0)} of ${f.best}` : null,
    };
}
/** What "Copy my results" copies: scores only, so nobody's day is spoiled. */
export const shareText = (league: string, day: string, url: string, done: Record<GameKey, string | null>) =>
    [`Game on Paper ${league} mini games, ${day}`, ...GAMES.filter((g) => done[g.key]).map((g) => `${g.label}: ${done[g.key]}`), url].join('\n');
