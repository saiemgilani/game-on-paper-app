/**
 * A college team's wins through a season against the wins its games gave it reason to expect (/team/<id>/wins, 'cfb-win-path'): the chance
 * the pregame model gave each game on the ratings of that week (utils/winForecast.ts), the chance on the ratings from before the season, and
 * the Deserved Win % its plays earned (cfb.paper_index_games). A game counts only where all of them exist, so the lines add up the same games.
 * Before a season's first Deserved Win % the other lines are drawn without it. The postseason comes last; its games are priced on the last
 * weekly ratings, which stop before it.
 */
import { POSTSEASON, laterGames, regularGames } from './bowlEligibility';
import { METRIC_YEAR } from './constants';
import { cleanNote } from './teamGames';
import { gameChance, type WinScheduleRow } from './winForecast';
import type { RatedTeam } from './whatIf';

export const WIN_PATH_FIRST_SEASON = 2005;
/** A win or loss this far from its Deserved Win % went against how the game was played. */
const TURNED = 0.6;
export interface PaperShareRow { game_id: number | string; team_id: number | string; paper_share: number | null }

/** `deserved` is null while a season has no Deserved Win % yet */
export interface PathTotal { won: number; preseason: number; pregame: number; deserved: number | null }

export interface PathGame {
    gameId: string; week: number; date: string; site: 'home' | 'away' | 'neutral';
    opponent: { id: string; name: string };
    won: boolean; score: string;
    /** null for a game left out of the lines: an FCS opponent, or too few plays for a Deserved Win % */
    counted: {
        preseason: number; pregame: number; deserved: number | null;
        /** each line after this game */
        sum: PathTotal;
    } | null;
    fcs: boolean;
    /** a conference title game the schedule names, a bowl or a playoff game, and its name */
    late: boolean; note: string | null;
}
/** The team's seasons the page has, newest first. */
export const winPathSeasons = (team?: { seasons?: readonly number[] }): number[] => (team?.seasons ?? []).filter((s) => s >= WIN_PATH_FIRST_SEASON && s <= METRIC_YEAR).sort((a, b) => b - a);

export interface WinPath {
    games: PathGame[]; counted: number; wins: number; losses: number;
    /** the lines' ends */
    total: PathTotal;
    /** the counted games won at a Deserved Win % of 40 or less, or lost at 60 or more, the widest gap first */
    turned: PathGame[];
}

/** `ratings` is blendedWeeks'. Null before the team's first counted game. */
export function winPath(id: string, rows: readonly WinScheduleRow[], ratings: ReadonlyMap<number, readonly RatedTeam[]>, shares: readonly PaperShareRow[], now: number): WinPath | null {
    const weeks = [...ratings.keys()].sort((a, b) => b - a);
    const teamAt = (team: string, week: number) => ratings.get(weeks.find((w) => w <= week) ?? 0)?.find((t) => t.id === team);
    const share = new Map(shares.filter((r) => String(r.team_id) === id && r.paper_share !== null).map((r) => [String(r.game_id), Number(r.paper_share)]));
    const scored = shares.length > 0;
    const total: PathTotal = { won: 0, preseason: 0, pregame: 0, deserved: scored ? 0 : null };
    const mine = (of: readonly WinScheduleRow[]) => of.filter((r) => r.completed && (String(r.home_id) === id || String(r.away_id) === id))
        .sort((a, b) => a.start_date!.localeCompare(b.start_date!) || Number(a.game_id) - Number(b.game_id));
    const priced = (late: boolean) => (r: WinScheduleRow): PathGame => {
        const home = String(r.home_id) === id, site = r.neutral_site ? 'neutral' : home ? 'home' : 'away', week = Number(r.week);
        const opponent = { id: String(home ? r.away_id : r.home_id), name: (home ? r.away_team : r.home_team) ?? '' };
        const [us, them] = home ? [r.home_points, r.away_points] : [r.away_points, r.home_points];
        const won = Number(us) > Number(them), deserved = scored ? share.get(String(r.game_id)) : null;
        // a week's ratings hold that week's games, so a game is priced on the week before it
        const chance = (at: number) => { const [a, b] = [teamAt(id, at), teamAt(opponent.id, at)]; return a && b ? gameChance(a, b, site) : null; };
        // the postseason's weeks start again at 1
        const [preseason, pregame] = [chance(0), chance(r.season_type_id === POSTSEASON ? Infinity : week - 1)];
        let counted: PathGame['counted'] = null;
        if (preseason !== null && pregame !== null && deserved !== undefined) {
            total.won += Number(won); total.preseason += preseason; total.pregame += pregame;
            if (deserved !== null) total.deserved! += deserved;
            counted = { preseason, pregame, deserved, sum: { ...total } };
        }
        return { gameId: String(r.game_id), week, date: r.start_date!, site, opponent, won, score: `${us}-${them}`, counted, fcs: preseason === null, late, note: late ? cleanNote(r.notes) : null };
    };
    const games = [...mine(regularGames(rows, now)).map(priced(false)), ...mine(laterGames(rows, now)).map(priced(true))];
    const counted = games.filter((g) => g.counted);
    if (!counted.length) return null;
    const gap = (g: PathGame) => (g.counted!.deserved === null ? 0 : Math.abs(Number(g.won) - g.counted!.deserved));
    return {
        games, counted: counted.length, wins: total.won, losses: counted.length - total.won, total,
        turned: counted.filter((g) => gap(g) >= TURNED).sort((a, b) => gap(b) - gap(a) || a.date.localeCompare(b.date)),
    };
}

export const WIN_CHART = { width: 480, height: 290, left: 26, top: 12, bottom: 246 };
/** Room for the labels at the lines' ends. */
const LABEL_WIDTH = 112, LABEL_GAP = 16;
export interface ChartLine { key: keyof WinPath['total']; label: string; end: number; points: string; labelY: number; width: number; dash?: string }
export interface WinChart { right: number; xTicks: { v: number; x: number }[]; yTicks: { v: number; y: number }[]; lines: ChartLine[]; /** halfway between the regular season's last game and the next; null without a counted game on both sides */ late: number | null }
const LINES: Pick<ChartLine, 'key' | 'label' | 'width' | 'dash'>[] = [
    { key: 'won', label: 'Won', width: 3 }, { key: 'preseason', label: 'Preseason', width: 2, dash: '2 5' },
    { key: 'pregame', label: 'Pregame', width: 2, dash: '9 5' }, { key: 'deserved', label: 'Deserved', width: 2 },
];
/** The running totals as lines from 0 before the first game. `deserved` false leaves that line out. */
export function winChart(path: WinPath, deserved: boolean): WinChart {
    const { width, left, top, bottom } = WIN_CHART, right = width - LABEL_WIDTH;
    const sums = path.games.flatMap((g) => (g.counted ? [g.counted.sum] : [])), n = sums.length;
    const lines = LINES.filter((l) => l.key !== 'deserved' || (deserved && path.total.deserved !== null)), end = (l: Pick<ChartLine, 'key'>) => path.total[l.key] ?? 0;
    const most = Math.max(1, Math.ceil(Math.max(...lines.map(end))));
    const x = (game: number) => Number((left + ((right - left) * game) / n).toFixed(1)), y = (v: number) => Number((bottom - ((bottom - top) * v) / most).toFixed(1));
    const drawn = lines.map((l): ChartLine => ({ ...l, end: end(l), points: [0, ...sums.map((s) => s[l.key] ?? 0)].map((v, i) => `${x(i)},${y(v)}`).join(' '), labelY: y(end(l)) }));
    // labels of lines that end together are spread a line apart, kept inside the plot
    const order = [...drawn].sort((a, b) => a.labelY - b.labelY);
    order.forEach((l, i) => { if (i) l.labelY = Math.max(l.labelY, order[i - 1].labelY + LABEL_GAP); });
    [...order].reverse().forEach((l, i, up) => { l.labelY = Math.min(l.labelY, i ? up[i - 1].labelY - LABEL_GAP : bottom); });
    const step = most > 8 ? 2 : 1, regular = path.games.filter((g) => g.counted && !g.late).length;
    return {
        right, lines: drawn, late: regular && regular < n ? x(regular + 0.5) : null,
        xTicks: sums.map((_, i) => ({ v: i + 1, x: x(i + 1) })),
        yTicks: Array.from({ length: Math.floor(most / step) + 1 }, (_, i) => ({ v: i * step, y: y(i * step) })),
    };
}
