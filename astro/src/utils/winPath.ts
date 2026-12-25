/**
 * A college team's wins through a season against the wins its games gave it reason to expect (/team/<id>/wins, 'cfb-win-path'): the chance
 * the pregame model gave each game on the ratings of that week (utils/winForecast.ts), the chance on the ratings from before the season, and
 * the Deserved Win % its plays earned (cfb.paper_index_games). A game counts only where all of them exist, so the lines add up the same games.
 */
import { regularGames } from './bowlEligibility';
import { gameChance, type WinScheduleRow } from './winForecast';
import type { RatedTeam } from './whatIf';

export const WIN_PATH_FIRST_SEASON = 2005;
/** A win or loss this far from its Deserved Win % went against how the game was played. */
const TURNED = 0.6;
export interface PaperShareRow { game_id: number | string; team_id: number | string; paper_share: number | null }

export interface PathGame {
    gameId: string; week: number; date: string; site: 'home' | 'away' | 'neutral';
    opponent: { id: string; name: string };
    won: boolean; score: string;
    /** null for a game left out of the lines: an FCS opponent, or too few plays for a Deserved Win % */
    counted: {
        preseason: number; pregame: number; deserved: number;
        /** each line after this game */
        sum: { won: number; preseason: number; pregame: number; deserved: number };
    } | null;
    fcs: boolean;
}
export interface WinPath {
    games: PathGame[]; counted: number; wins: number; losses: number;
    /** the lines' ends */
    total: { won: number; preseason: number; pregame: number; deserved: number };
    /** the counted games won at a Deserved Win % of 40 or less, or lost at 60 or more, the widest gap first */
    turned: PathGame[];
}

/** `ratings` is blendedWeeks'. Null before the team's first counted game. */
export function winPath(id: string, rows: readonly WinScheduleRow[], ratings: ReadonlyMap<number, readonly RatedTeam[]>, shares: readonly PaperShareRow[], now: number): WinPath | null {
    const weeks = [...ratings.keys()].sort((a, b) => b - a);
    const teamAt = (team: string, week: number) => ratings.get(weeks.find((w) => w <= week) ?? 0)?.find((t) => t.id === team);
    const share = new Map(shares.filter((r) => String(r.team_id) === id && r.paper_share !== null).map((r) => [String(r.game_id), Number(r.paper_share)]));
    const total = { won: 0, preseason: 0, pregame: 0, deserved: 0 };
    const mine = regularGames(rows, now).filter((r) => r.completed && (String(r.home_id) === id || String(r.away_id) === id))
        .sort((a, b) => a.start_date!.localeCompare(b.start_date!) || Number(a.game_id) - Number(b.game_id));
    const games = mine.map((r): PathGame => {
        const home = String(r.home_id) === id, site = r.neutral_site ? 'neutral' : home ? 'home' : 'away', week = Number(r.week);
        const opponent = { id: String(home ? r.away_id : r.home_id), name: (home ? r.away_team : r.home_team) ?? '' };
        const [us, them] = home ? [r.home_points, r.away_points] : [r.away_points, r.home_points];
        const won = Number(us) > Number(them), deserved = share.get(String(r.game_id));
        // a week's ratings hold that week's games, so a game is priced on the week before it
        const chance = (at: number) => { const [a, b] = [teamAt(id, at), teamAt(opponent.id, at)]; return a && b ? gameChance(a, b, site) : null; };
        const [preseason, pregame] = [chance(0), chance(week - 1)];
        let counted: PathGame['counted'] = null;
        if (preseason !== null && pregame !== null && deserved !== undefined) {
            total.won += Number(won); total.preseason += preseason; total.pregame += pregame; total.deserved += deserved;
            counted = { preseason, pregame, deserved, sum: { ...total } };
        }
        return { gameId: String(r.game_id), week, date: r.start_date!, site, opponent, won, score: `${us}-${them}`, counted, fcs: preseason === null };
    });
    const counted = games.filter((g) => g.counted);
    if (!counted.length) return null;
    const gap = (g: PathGame) => Math.abs(Number(g.won) - g.counted!.deserved);
    return {
        games, counted: counted.length, wins: total.won, losses: counted.length - total.won, total,
        turned: counted.filter((g) => gap(g) >= TURNED).sort((a, b) => gap(b) - gap(a) || a.date.localeCompare(b.date)),
    };
}

export const WIN_CHART = { width: 480, height: 290, left: 26, top: 12, bottom: 246 };
/** Room for the labels at the lines' ends. */
const LABEL_WIDTH = 112, LABEL_GAP = 16;
export interface ChartLine { key: keyof WinPath['total']; label: string; end: number; points: string; labelY: number; width: number; dash?: string }
export interface WinChart { right: number; xTicks: { v: number; x: number }[]; yTicks: { v: number; y: number }[]; lines: ChartLine[] }
const LINES: Pick<ChartLine, 'key' | 'label' | 'width' | 'dash'>[] = [
    { key: 'won', label: 'Won', width: 3 }, { key: 'preseason', label: 'Preseason', width: 2, dash: '2 5' },
    { key: 'pregame', label: 'Pregame', width: 2, dash: '9 5' }, { key: 'deserved', label: 'Deserved', width: 2 },
];
/** The running totals as lines from 0 before the first game. `deserved` false leaves that line out. */
export function winChart(path: WinPath, deserved: boolean): WinChart {
    const { width, left, top, bottom } = WIN_CHART, right = width - LABEL_WIDTH;
    const sums = path.games.flatMap((g) => (g.counted ? [g.counted.sum] : [])), n = sums.length;
    const lines = LINES.filter((l) => deserved || l.key !== 'deserved');
    const most = Math.max(1, Math.ceil(Math.max(...lines.map((l) => path.total[l.key]))));
    const x = (game: number) => Number((left + ((right - left) * game) / n).toFixed(1)), y = (v: number) => Number((bottom - ((bottom - top) * v) / most).toFixed(1));
    const drawn = lines.map((l): ChartLine => ({ ...l, end: path.total[l.key], points: [0, ...sums.map((s) => s[l.key])].map((v, i) => `${x(i)},${y(v)}`).join(' '), labelY: y(path.total[l.key]) }));
    // labels of lines that end together are spread a line apart, kept inside the plot
    const order = [...drawn].sort((a, b) => a.labelY - b.labelY);
    order.forEach((l, i) => { if (i) l.labelY = Math.max(l.labelY, order[i - 1].labelY + LABEL_GAP); });
    [...order].reverse().forEach((l, i, up) => { l.labelY = Math.min(l.labelY, i ? up[i - 1].labelY - LABEL_GAP : bottom); });
    const step = most > 8 ? 2 : 1;
    return {
        right, lines: drawn,
        xTicks: sums.map((_, i) => ({ v: i + 1, x: x(i + 1) })),
        yTicks: Array.from({ length: Math.floor(most / step) + 1 }, (_, i) => ({ v: i * step, y: y(i * step) })),
    };
}
