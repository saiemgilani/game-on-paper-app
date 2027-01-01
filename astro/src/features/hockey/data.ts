/**
 * The hockey pages' reads: our own NHL release files on sportsdataverse-data, straight from GitHub. No table holds them yet, so the Worker
 * joins a season's files, keeps the columns the pages print, and saves that in KV. A season's numbers and its rosters are separate files; a player
 * the roster does not name is dropped only if the roster itself was read. A missing file (404) is null; any other failure throws and is not saved.
 */
import { env } from 'cloudflare:workers';
import { safeCachePut } from '../../utils/misc';
import { num, readCsv } from './csv';

const RELEASES = 'https://github.com/sportsdataverse/sportsdataverse-data/releases/download';
const TIMEOUT_MS = 8000;
const HOUR = 3600;

async function readRelease(tag: string, file: string): Promise<string | null> {
    const res = await fetch(`${RELEASES}/${tag}/${file}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'User-Agent': 'game-on-paper' },
        cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': HOUR, 404: 300, '500-599': 0 } },
    } as RequestInit);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${file} answered ${res.status}`);
    return res.text();
}

/** The saved copy of a season's rows, or what `build` makes. Null (no file) is not saved: the file may come today. */
async function saved<T>(key: string, ttl: number, build: () => Promise<T | null>): Promise<T | null> {
    const full = `nhl:v1:${key}`;
    const hit = await env.SDV_API_CACHE.get(full, 'json').catch(() => null) as T | null;
    if (hit) return hit;
    const made = await build();
    if (made) await safeCachePut(env.SDV_API_CACHE, full, JSON.stringify(made), ttl);
    return made;
}
const ttlFor = (season: number, current: number, live: number) => (season === current ? live : 7 * 24 * HOUR);

interface Player { name: string; position: string; teams: string[] }
/** Each player's name, position and teams in the order they dressed for them. The file has a row a player a game. */
export function readPlayers(csv: string): Record<string, Player> {
    const rows = readCsv(csv, ['player_id', 'full_name', 'team_abbr', 'position_code', 'game_date']);
    const first = new Map<string, Map<string, string>>();
    const players: Record<string, Player> = {};
    for (const r of rows) {
        players[r.player_id] ??= { name: r.full_name, position: r.position_code, teams: [] };
        const teams = first.get(r.player_id) ?? first.set(r.player_id, new Map()).get(r.player_id)!;
        const seen = teams.get(r.team_abbr);
        if (seen === undefined || r.game_date < seen) teams.set(r.team_abbr, r.game_date);
    }
    for (const [id, teams] of first) players[id].teams = [...teams].sort((a, b) => a[1].localeCompare(b[1])).map(([t]) => t);
    return players;
}
/** Not saved on its own: an older saved roster would leave out a player called up since, and with him his row. */
const players = async (season: number) => {
    const csv = await readRelease('nhl_rosters', `rosters_${season}.csv`);
    return csv === null ? null : readPlayers(csv);
};

/** "2026-12-27 01:45:00 EST" in a release's timestamp.json: the day, or null. It is the release's newest upload, so it says nothing of a past season's file. */
async function updatedOn(tag: string, season: number, current: number): Promise<string | null> {
    if (season !== current) return null;
    try {
        const day = (JSON.parse(await readRelease(tag, 'timestamp.json') ?? '{}') as { last_updated?: string }).last_updated?.slice(0, 10);
        return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
    } catch { return null; } // the date is a note under the table; the table stands without it
}

export interface Skater extends Player {
    id: string;
    war: number; gar: number; evOff: number; evDef: number; pp: number; pk: number; pens: number; faceoffs: number;
    /** goals per 60 five-on-five minutes; null when he has no RAPM row */
    net: number | null; off: number | null; def: number | null; minutes: number | null;
}
export interface SkaterSeason { updated: string | null; skaters: Skater[] }

export function joinSkaters(warCsv: string, rapmCsv: string, roster: Record<string, Player>): Skater[] {
    const rapm = new Map(readCsv(rapmCsv, ['player_id', 'xg_rapm_off', 'xg_rapm_def', 'xg_rapm', 'toi_minutes']).map((r) => [r.player_id, r]));
    const out: Skater[] = [];
    for (const r of readCsv(warCsv, ['player_id', 'ev_off', 'ev_def', 'pp', 'pk', 'pens', 'faceoffs', 'gar', 'war'])) {
        const p = roster[r.player_id];
        const war = num(r.war);
        if (!p || p.position === 'G' || war === null) continue; // the file scores goalies' few skating events too
        const m = rapm.get(r.player_id);
        out.push({
            id: r.player_id, ...p, war, gar: num(r.gar) ?? 0, evOff: num(r.ev_off) ?? 0, evDef: num(r.ev_def) ?? 0, pp: num(r.pp) ?? 0, pk: num(r.pk) ?? 0,
            pens: num(r.pens) ?? 0, faceoffs: num(r.faceoffs) ?? 0,
            net: m ? num(m.xg_rapm) : null, off: m ? num(m.xg_rapm_off) : null, def: m ? num(m.xg_rapm_def) : null, minutes: m ? num(m.toi_minutes) : null,
        });
    }
    return out;
}
export const loadSkaters = (season: number, current: number) => saved<SkaterSeason>(`skaters:${season}`, ttlFor(season, current, 6 * HOUR), async () => {
    const [war, rapm, roster, updated] = await Promise.all([
        readRelease('nhl_skater_war', `nhl_skater_war_${season}.csv`), readRelease('nhl_skater_rapm', `nhl_skater_rapm_${season}.csv`), players(season), updatedOn('nhl_skater_war', season, current),
    ]);
    return war === null || rapm === null || roster === null ? null : { updated, skaters: joinSkaters(war, rapm, roster) };
});

export interface Goalie { id: string; name: string; teams: string[]; shots: number; xga: number; ga: number; gsax: number; per60: number | null }
export interface GoalieSeason { updated: string | null; goalies: Goalie[] }
export function joinGoalies(csv: string, roster: Record<string, Player>): Goalie[] {
    const out: Goalie[] = [];
    for (const r of readCsv(csv, ['player_id', 'goalie', 'shots', 'xga', 'ga', 'gsax', 'gsax_per_60'])) {
        const gsax = num(r.gsax);
        if (gsax === null) continue;
        out.push({ id: r.player_id, name: roster[r.player_id]?.name ?? r.goalie, teams: roster[r.player_id]?.teams ?? [], shots: num(r.shots) ?? 0, xga: num(r.xga) ?? 0, ga: num(r.ga) ?? 0, gsax, per60: num(r.gsax_per_60) });
    }
    return out;
}
export const loadGoalies = (season: number, current: number) => saved<GoalieSeason>(`goalies:${season}`, ttlFor(season, current, 6 * HOUR), async () => {
    const [csv, roster, updated] = await Promise.all([readRelease('nhl_goalie_gsax', `nhl_goalie_gsax_${season}.csv`), players(season), updatedOn('nhl_goalie_gsax', season, current)]);
    return csv === null || roster === null ? null : { updated, goalies: joinGoalies(csv, roster) };
});

export interface TeamRating { team: string; games: number; xgf: number; xga: number; net: number }
export interface RatingSeason {
    /** every game before this day counts, and no later one: YYYY-MM-DD */
    before: string;
    teams: TeamRating[];
}
/**
 * Each team's newest rating. The file has a row a team for every day of the season, the days still to come included, and those repeat the last known
 * state, so the day that matters is the last one on which any team's games went up. The file's goals (adj_gf, adj_ga) are left out: they are five-on-five
 * goals set around the all-situations average, about a goal a game too high.
 */
export function newestRatings(csv: string): RatingSeason | null {
    const rows = readCsv(csv, ['as_of_date', 'team', 'adj_xgf', 'adj_xga', 'adj_xg_net', 'games']).sort((a, b) => a.as_of_date.localeCompare(b.as_of_date));
    const last = new Map<string, (typeof rows)[number]>();
    let before = '';
    for (const r of rows) {
        const games = num(r.games) ?? 0;
        if (games > (num(last.get(r.team)?.games ?? '') ?? 0)) before = r.as_of_date;
        last.set(r.team, r);
    }
    if (!before) return null;
    return {
        before: before.slice(0, 10),
        teams: [...last.values()].map((r) => ({ team: r.team, games: num(r.games) ?? 0, xgf: num(r.adj_xgf) ?? 0, xga: num(r.adj_xga) ?? 0, net: num(r.adj_xg_net) ?? 0 })),
    };
}
export const loadRatings = (season: number, current: number) => saved<RatingSeason>(`ratings:${season}`, ttlFor(season, current, 6 * HOUR), async () => {
    const csv = await readRelease('nhl_team_ratings', `nhl_team_ratings_${season}.csv`);
    return csv === null ? null : newestRatings(csv);
});

export interface Game {
    id: string; date: string; time: string; home: string; away: string; playoff: boolean;
    /** null until it is final */
    homeScore: number | null; awayScore: number | null;
    /** home team's chance to win, overtime and shootout included; null when neither team had played yet */
    homeWin: number | null; margin: number | null; total: number | null; tie: number | null;
}
export interface GameSeason { games: Game[] }
const FINAL = new Set(['OFF', 'FINAL']);
export function joinGames(scheduleCsv: string, forecastCsv: string): Game[] {
    const forecasts = new Map(readCsv(forecastCsv, ['game_id', 'exp_margin', 'home_win_prob', 'exp_total', 'reg_tie_prob']).map((r) => [r.game_id, r]));
    return readCsv(scheduleCsv, ['game_id', 'game_type', 'game_date', 'game_time', 'home_team_abbr', 'away_team_abbr', 'home_score', 'away_score', 'game_state'])
        .filter((g) => g.game_type === 'R' || g.game_type === 'P')
        .map((g) => {
            const f = forecasts.get(g.game_id);
            const final = FINAL.has(g.game_state);
            const homeWin = f ? num(f.home_win_prob) : null;
            return {
                id: g.game_id, date: g.game_date.slice(0, 10), time: g.game_time, home: g.home_team_abbr, away: g.away_team_abbr, playoff: g.game_type === 'P',
                homeScore: final ? num(g.home_score) : null, awayScore: final ? num(g.away_score) : null,
                homeWin, margin: homeWin === null ? null : num(f!.exp_margin), total: homeWin === null ? null : num(f!.exp_total), tie: homeWin === null ? null : num(f!.reg_tie_prob),
            };
        })
        .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
}
export const loadGames = (season: number, current: number) => saved<GameSeason>(`games:${season}`, ttlFor(season, current, HOUR), async () => {
    const [schedule, forecasts] = await Promise.all([readRelease('nhl_schedules', `nhl_schedule_${season}.csv`), readRelease('nhl_game_predictions', `nhl_game_predictions_${season}.csv`)]);
    return schedule === null || forecasts === null ? null : { games: joinGames(schedule, forecasts) };
});

export interface ForecastRecord { games: number; right: number; brier: number; baseline: number; homeRate: number }
/** How the season's forecasts did on finished games, beside always giving the home team its season-long share. A 50-50 forecast picks no one and is left out of `right`. */
export function forecastRecord(games: readonly Game[]): ForecastRecord | null {
    const done = games.filter((g) => g.homeWin !== null && g.homeScore !== null && g.awayScore !== null && g.homeScore !== g.awayScore);
    if (!done.length) return null;
    const won = (g: Game) => (g.homeScore! > g.awayScore! ? 1 : 0);
    const homeRate = done.reduce((s, g) => s + won(g), 0) / done.length;
    const mean = (f: (g: Game) => number) => done.reduce((s, g) => s + f(g), 0) / done.length;
    return { games: done.length, right: done.filter((g) => g.homeWin !== 0.5 && (g.homeWin! > 0.5) === (won(g) === 1)).length, brier: mean((g) => (g.homeWin! - won(g)) ** 2), baseline: mean((g) => (homeRate - won(g)) ** 2), homeRate };
}
