import { lineOf, type FieldGoals, type PlayerGame } from "./aggregate";

/** Shotline-style rolling-window leaderboards: each player's latest N games against the league. */

export const LEADER_WINDOWS = [5, 10, 20] as const;
export type LeaderWindow = (typeof LEADER_WINDOWS)[number];

export const LEADER_METRICS = ["fgPct", "efgPct", "fg3Pct", "improved"] as const;
/**
 * BB-G11 ('bball-rolling-movers'): the same change as "improved", the window eFG% minus his season eFG%, ranked from the largest
 * drop. Not in LEADER_METRICS: only a leaderBoards call with `movers` builds it, so the boards are unchanged without the flag.
 */
export const MOVER_METRIC = "declined" as const;

/**
 * BB-G11: with the movers flag both change boards need this many season FGA (the baseline's own sample, the window's
 * games included). At 100 attempts a season eFG% is good to about +/-5 points (one standard error, 0.5 / sqrt(100)), so the
 * baseline's noise stays well under the changes the boards rank. The precision depends on attempts, not schedule length,
 * so every league uses it; it is also the NBA's season bar for the rank lists and the scatter.
 */
export const MOVER_MIN_SEASON_FGA = 100;
export type LeaderMetric = (typeof LEADER_METRICS)[number] | typeof MOVER_METRIC;

export const LEADER_LABELS: Record<LeaderMetric, string> = {
  fgPct: "FG%",
  efgPct: "eFG%",
  fg3Pct: "3P%",
  improved: "Most improved",
  declined: "Most declined",
};

/** Eligible in a window of n games: bars.fga attempts per game (and bars.fg3a threes per game for 3P%); the NBA's 5 / 3 by default. */
export interface LeaderBars { fga: number; fg3a: number }
export const NBA_LEADER_BARS: LeaderBars = { fga: 5, fg3a: 3 };
export const minAttempts = (n: number, bars: LeaderBars = NBA_LEADER_BARS) => bars.fga * n;
export const minThrees = (n: number, bars: LeaderBars = NBA_LEADER_BARS) => bars.fg3a * n;

/** Active shooters only (R-BN-27): a window ending more than this many days before the season's latest game is dropped. */
export const ACTIVE_DAYS = 14;

const activeFrom = (latest: string) => {
  const t = new Date(`${latest}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ACTIVE_DAYS);
  return t.toISOString().slice(0, 10);
};

/** The earliest window end that still counts as active: the season's latest game minus ACTIVE_DAYS. */
export function activeSince(players: PlayerGames[]): string | null {
  let latest = "";
  for (const p of players) {
    const d = p.games[p.games.length - 1]?.date;
    if (d && d > latest) latest = d;
  }
  return latest ? activeFrom(latest) : null;
}

/**
 * The same cut per team: each team's latest game minus ACTIVE_DAYS, keyed by the team of a player's latest game. A
 * season that runs through a tournament (college, D23) ends on one final; against that date only the last few teams
 * left would count as active (self-review on #342: 279 of 3,819 players from 32 of 365 teams on 2026).
 */
export function activeSinceByTeam(players: PlayerGames[]): Map<number, string> {
  const latest = new Map<number, string>();
  for (const p of players) {
    const d = p.games[p.games.length - 1]?.date;
    if (d && d > (latest.get(p.team_id) ?? "")) latest.set(p.team_id, d);
  }
  return new Map([...latest].map(([team, d]) => [team, activeFrom(d)]));
}

export interface PlayerGames {
  person_id: number;
  name: string;
  /** His team in his latest game. */
  team_id: number;
  team: string;
  games: PlayerGame[]; // date order
}

export interface WindowLine extends FieldGoals {
  games: number;
  from: string;
  to: string;
}

/** The player's last `n` games with a field-goal attempt (fewer if he has fewer), pooled. */
export function windowLine(games: PlayerGame[], n: number): WindowLine | null {
  const last = games.slice(-n);
  if (!last.length) return null;
  const fg = { attempts: 0, makes: 0, fg3a: 0, fg3m: 0 };
  for (const g of last) {
    fg.attempts += g.attempts;
    fg.makes += g.makes;
    fg.fg3a += g.fg3a;
    fg.fg3m += g.fg3m;
  }
  return { ...fg, games: last.length, from: last[0].date, to: last[last.length - 1].date };
}

export interface LeaderRow {
  person_id: number;
  name: string;
  /** His team in the window's last game. */
  team_id: number;
  team: string;
  rank: number;
  /** The ranked number: the window's rate, or for "improved" and "declined" the window eFG% minus his season eFG%. */
  value: number;
  window: WindowLine;
  /** His season eFG% ("improved" and "declined" only; with `movers` the other boards' rows leave the field out). */
  seasonEfg?: number | null;
}

/**
 * One board: eligible players ranked on `metric` over their last `n` games with a field-goal
 * attempt (competition ranking: ties share a rank). A full window is required (n such games) so a
 * 5-game rookie is not compared with a 20-game window; with `since` (one date, or one per team), a window that ended before
 * that date (an inactive shooter) is left out. With `seasonLines` (the game rows are a window, D26), "improved"
 * compares with his season line from them instead of with every game read. "declined" is that change ranked ascending.
 * With `minSeasonFga` (BB-G11's movers), both change boards need that many season FGA and keep only their own sign: a rise
 * on "improved", a drop on "declined".
 */
export function leaderboard(players: PlayerGames[], n: number, metric: LeaderMetric, since: string | ReadonlyMap<number, string> | null = null, bars: LeaderBars = NBA_LEADER_BARS, seasonLines?: ReadonlyMap<number, FieldGoals>, minSeasonFga?: number): LeaderRow[] {
  const rows: Omit<LeaderRow, "rank">[] = [];
  for (const p of players) {
    const w = windowLine(p.games, n);
    if (!w || w.games < n || w.attempts < minAttempts(n, bars)) continue;
    const cut = since === null || typeof since === "string" ? since : since.get(p.team_id) ?? null;
    if (cut !== null && w.to < cut) continue;
    const line = lineOf(w);
    let value: number | null;
    let seasonEfg: number | null = null;
    if (metric === "fg3Pct") value = w.fg3a >= minThrees(n, bars) ? line.fg3Pct : null;
    else if (metric === "improved" || metric === "declined") {
      const season = seasonLines?.get(p.person_id) ?? windowLine(p.games, p.games.length) ?? w;
      seasonEfg = lineOf(season).efgPct;
      value = line.efgPct !== null && seasonEfg !== null ? line.efgPct - seasonEfg : null;
      if (minSeasonFga !== undefined && (season.attempts < minSeasonFga || (value !== null && (metric === "improved" ? value <= 0 : value >= 0)))) continue;
    } else value = line[metric];
    if (value === null) continue;
    rows.push({ person_id: p.person_id, name: p.name, team_id: p.team_id, team: p.team, value, window: w, seasonEfg });
  }
  const dir = metric === "declined" ? -1 : 1;
  rows.sort((a, b) => dir * (b.value - a.value) || a.name.localeCompare(b.name));
  let rank = 0;
  return rows.map((r, i) => {
    if (i === 0 || r.value !== rows[i - 1].value) rank = i + 1;
    return { ...r, rank };
  });
}

interface Board {
  /** The top rows. */
  rows: LeaderRow[];
  /** Highlighted-team players ranked below the top rows (so a featured team's players always show; empty without one). */
  also: LeaderRow[];
  eligible: number;
}

/** The "declined" board exists only when leaderBoards was asked for it (`movers`). */
export type Boards = Record<LeaderWindow, Record<(typeof LEADER_METRICS)[number], Board> & Partial<Record<typeof MOVER_METRIC, Board>>>;

/** A restricted leaders read (D26): the windows to build, and each player's season line when the game rows are not the season. */
export interface LeaderOptions {
  windows?: readonly LeaderWindow[];
  seasonLines?: ReadonlyMap<number, FieldGoals>;
  /** "Active" measured from each team's latest game, not the season's (a college season ends on one final, D23). */
  activeByTeam?: boolean;
  /** BB-G11: also build the "declined" board, and hold both change boards to MOVER_MIN_SEASON_FGA and their own sign. */
  movers?: boolean;
}

/** The first `top` rows, extended to the end of a tie group that straddles the cut. */
export function topRows(ranked: LeaderRow[], top: number): LeaderRow[] {
  let end = Math.min(top, ranked.length);
  while (end > 0 && end < ranked.length && ranked[end].rank === ranked[end - 1].rank) end++;
  return ranked.slice(0, end);
}

/**
 * Every window x metric board of active shooters, top `top` rows each (ties kept whole), plus the highlighted team's other rows.
 * `opts.windows` limits the windows built (only those keys exist); with no options the boards are every window's.
 */
export function leaderBoards(players: PlayerGames[], highlightTeamId: number | null, top = 15, bars: LeaderBars = NBA_LEADER_BARS, opts: LeaderOptions = {}): Boards {
  const since = opts.activeByTeam ? activeSinceByTeam(players) : activeSince(players);
  const out = {} as Boards;
  for (const n of opts.windows ?? LEADER_WINDOWS) {
    out[n] = {} as Boards[LeaderWindow];
    for (const metric of opts.movers ? [...LEADER_METRICS, MOVER_METRIC] : LEADER_METRICS) {
      const ranked = leaderboard(players, n, metric, since, bars, opts.seasonLines, opts.movers ? MOVER_MIN_SEASON_FGA : undefined);
      // the boards travel to the browser as island props, and only the change boards read seasonEfg: with movers' fifth board on
      // the page, the other rows don't carry an empty one each
      const all = opts.movers ? ranked.map(({ seasonEfg, ...r }) => (seasonEfg == null ? r : { ...r, seasonEfg })) : ranked;
      const rows = topRows(all, top);
      out[n][metric] = { rows, also: all.slice(rows.length).filter((r) => r.team_id === highlightTeamId), eligible: all.length };
    }
  }
  return out;
}
