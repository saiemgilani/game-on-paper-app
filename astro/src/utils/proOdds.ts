/** The Pro odds board (gop-pro odds.py -> `pro/odds/odds.json`, flag 'pro-odds'): types and formatting. */
import { BASKETBALL_LEAGUES, LEAGUES } from './league';
import { PROPS_LEAGUES } from './playerProps';
import { listPhrase } from './plus';

/**
 * The odds pieces every Pro plan opens, as /pricing and /pro list them: the odds board, the basketball game page's
 * market panels (features.ts BBALL_PRO_FLAGS) and the NFL game page's props panel (NFL_PRO_FLAGS, ACC-2026-0367). Each
 * is listed only while its own flag is on for the viewer (owner 2026-12-11 23:05 ET: the copy goes public with the
 * flags), and a panel only with a league it renders on live.
 */
export function proOddsItems(enabled: (flag: string) => boolean): string[] {
    const propsLeagues = PROPS_LEAGUES.filter(enabled).map((l) => LEAGUES[l].name);
    return [
        ...(enabled('pro-odds') ? ["The odds board: every book's moneyline for each upcoming game, its hold and no-vig fair odds, the consensus and the best price on each side"] : []),
        ...(enabled('bball-lines') && BASKETBALL_LEAGUES.some(enabled) ? ["Lines and markets on basketball game pages with a market on file: the open and close spread, total and moneylines, and the market's no-vig win chance beside ours"] : []),
        ...(enabled('bball-props') && propsLeagues.length ? [`Player props on ${listPhrase(propsLeagues)} game pages with lines on file: each player's closing line per stat and the books' no-vig chance of the over`] : []),
        ...(enabled('nfl-props') && enabled('nfl') ? ["Player props on NFL game pages with lines on file: each player's closing passing, rushing and receiving lines and the books' no-vig chance of the over"] : []),
    ];
}

export interface OddsBook {
    book: string; updated: string | null; away_price: number; home_price: number; hold: number
    away_fair: number | null; home_fair: number | null; note: string | null
}
export interface OddsGame {
    id: string; start: string; away: string; home: string
    consensus: { away: number; home: number } | null
    /** edge: consensus fair minus the best price's implied chance; positive = the price pays more than fair. */
    best: Record<'away' | 'home', { book: string; price: number; edge: number | null }>
    best_hold: number; crossed: boolean; books: OddsBook[]
}
export interface OddsBoard {
    snapshot: string; rendered: string; headlines: string[]; limits: string[]
    leagues: { key: string; name: string; games: OddsGame[] }[]
}

/** American odds -> the book's implied probability, margin included. */
export function implied(price: number): number {
    return price > 0 ? 100 / (price + 100) : -price / (-price + 100);
}

/** `+145` / `-175` / `EVEN` (+100). */
export function fmtAmerican(price: number): string {
    if (price === 100 || price === -100) return 'EVEN';
    return price > 0 ? `+${price}` : String(price);
}

/** 0.6177 -> `61.8%`; null -> an em dash. `signed` prefixes a + on positives (edges). */
export function fmtPct(p: number | null, signed = false): string {
    if (p === null || Number.isNaN(p)) return '—';
    const s = `${(p * 100).toFixed(1)}%`;
    return signed && p > 0 ? `+${s}` : s;
}

/** A game's start in US Eastern time, `Thu, Nov 27, 1:00 PM ET`. */
export function fmtStart(iso: string): string {
    const d = new Date(iso);
    return `${d.toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ET`;
}

/** The league to show: the requested key when the board has it, else the first league with games. */
export function pickLeague(board: OddsBoard, requested: string | null): OddsBoard['leagues'][number] | null {
    return board.leagues.find((l) => l.key === requested) ?? board.leagues.find((l) => l.games.length > 0) ?? board.leagues[0] ?? null;
}
