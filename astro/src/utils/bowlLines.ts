/**
 * The bowls and playoff games `matchup_line` leaves out (it has the title game, and from 2024 the playoff), priced from the sportsbook rows behind
 * it: the same average across books, one number a book. Checked on every game both tables had from 2020 to 2025: the closing numbers are the same. Used by /lines and
 * /against-the-spread. A game already in `matchup_line` is never priced twice, so this fills nothing once that table has every bowl. Pure.
 */
type Id = number | string;
/** Before it the rows name teams by a sportsbook's own abbreviations, so a side can't be told for certain. */
export const BOWL_LINES_FIRST_SEASON = 2020;
export interface BookLineRow { game_id: Id; market_type: string; abbr: string | null; book: string; lines: number | null; opening_lines: number | null }
export const BOOK_LINE_COLUMNS = 'game_id,market_type,abbr,book,lines,opening_lines';
/** A game of the schedule. */
export interface BowlScheduleRow {
    game_id: Id; season: Id; season_type: string; start_date: string | null; completed?: boolean | null; neutral_site: boolean | null;
    home_id: Id; home_team: string; home_division: string | null; home_points: number | null;
    away_id: Id; away_team: string; away_division: string | null; away_points: number | null;
}
interface Priced { game_id: Id; season: Id; home_team_id: Id; home_conference?: string | null; away_team_id: Id; away_conference?: string | null }
export interface BowlRow {
    game_id: Id; season: Id; week: number; season_type: string; start_date: string; neutral_site: boolean | null;
    home_team_id: Id; home_team: string; home_conference: string | null; home_points: number | null;
    away_team_id: Id; away_team: string; away_conference: string | null; away_points: number | null;
    spread: number | null; spread_open: number | null; over_under: number | null; over_under_open: number | null;
}
/** Late in 2025 one book is listed twice, "Draft Kings" and "DraftKings": it counts once, the spaced spelling's number first, as in `matchup_line`. */
const mean = (rows: readonly BookLineRow[], of: 'lines' | 'opening_lines') => {
    const books = new Map<string, number>();
    for (const r of [...rows].sort((a, b) => Number(b.book.includes(' ')) - Number(a.book.includes(' ')))) {
        const book = r.book.replaceAll(' ', ''), v = r[of];
        if (v !== null && !books.has(book)) books.set(book, v);
    }
    return books.size ? [...books.values()].reduce((a, b) => a + b, 0) / books.size : null;
};
/** One row for each bowl between two FBS teams that has a line and is not among `games`, shaped as theirs. */
export function bowlRows(games: readonly Priced[], schedule: readonly BowlScheduleRow[], books: readonly BookLineRow[]): BowlRow[] {
    const have = new Set(games.map((g) => Number(g.game_id))), by = new Map<number, BookLineRow[]>(), leagues = new Map<string, string | null>();
    for (const g of games) for (const s of ['home', 'away'] as const) leagues.set(`${Number(g.season)}:${Number(g[`${s}_team_id`])}`, g[`${s}_conference`] ?? null);
    for (const r of books) { const id = Number(r.game_id), own = by.get(id); if (own) own.push(r); else by.set(id, [r]); }
    return schedule.flatMap((g): BowlRow[] => {
        const id = Number(g.game_id), rows = by.get(id);
        if (!rows || have.has(id) || g.season_type !== 'postseason' || !g.start_date || g.home_division !== 'fbs' || g.away_division !== 'fbs') return [];
        // the home team's spread, as matchup_line has it; over and under carry the same total
        const spread = rows.filter((r) => r.market_type === 'spread' && r.abbr === g.home_team), total = rows.filter((r) => r.market_type === 'total' && r.abbr === 'over');
        const line = { spread: mean(spread, 'lines'), spread_open: mean(spread, 'opening_lines'), over_under: mean(total, 'lines'), over_under_open: mean(total, 'opening_lines') };
        if (line.spread === null && line.over_under === null) return [];
        const over = g.completed === undefined || g.completed === true, league = (team: Id) => leagues.get(`${Number(g.season)}:${Number(team)}`) ?? null;
        return [{
            game_id: id, season: g.season, week: 1, season_type: g.season_type, start_date: g.start_date, neutral_site: g.neutral_site, ...line,
            home_team_id: g.home_id, home_team: g.home_team, home_conference: league(g.home_id), home_points: over ? g.home_points : null,
            away_team_id: g.away_id, away_team: g.away_team, away_conference: league(g.away_id), away_points: over ? g.away_points : null,
        }];
    });
}
