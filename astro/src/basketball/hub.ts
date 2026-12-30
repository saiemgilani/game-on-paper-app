// BB-G47's league hub (/nba, /wnba, /mbb, /wbb behind 'bball-hub'): the pure parts, the market line a card prints and the page
// index. The route is routes/basketball/hub.ts, the template components/routes/BasketballHubRoute.astro.
import type { ESPNCompetition } from '../resources/espn';
import type { GameLineRow } from '../resources/gameLines';
import { BASKETBALL, basketballPages } from './config';
import { playerHref, teamHrefFromEspn } from '../nba/links';
import type { BasketballLeague } from '../utils/league';

/** What one card prints under its teams. Every field is null when game_lines has no value for it. */
export interface HubLine {
    /** the favourite and the closing spread ('BOS -5.5', 'Pick'); the opening one when no book closed */
    spread: string | null;
    total: number | null;
    /** the market favourite and its no-vig win probability, a whole percent ('BOS 63%') */
    wp: string | null;
    /** finals: who covered the closing spread ('BOS covered', 'Push') */
    cover: string | null;
    /** finals: the market underdog won (see `hubLine`) */
    upset: boolean;
}

/**
 * An upset is a final the market underdog won (Nov 17 decisions, #458): its no-vig pregame win probability under 50% as the card
 * prints it (a whole percent, so a card reading 50% has no underdog); with no market WP, the side getting points.
 */
export const UPSET_WP = 0.5;

const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function underdog(homeWp: number | null, spread: number | null): 'home' | 'away' | null {
    if (homeWp !== null) {
        const pct = Math.round(homeWp * 100);
        return pct === UPSET_WP * 100 ? null : pct < UPSET_WP * 100 ? 'home' : 'away';
    }
    return spread === null || spread === 0 ? null : spread > 0 ? 'home' : 'away';
}

/**
 * A game_lines row as card copy. `abbr` names ESPN's home and away sides (every `_home` column is ESPN's home team);
 * `winner` is the final's winning side, null for a game not final (or a tie the feed should never send).
 */
export function hubLine(row: GameLineRow | undefined, abbr: { home: string; away: string }, winner: 'home' | 'away' | null): HubLine | null {
    if (!row) return null;
    const spread = num(row.spread_home_close) ?? num(row.spread_home_open);
    const homeWp = num(row.market_home_wp_close) ?? num(row.market_home_wp_open);
    const total = num(row.total_close) ?? num(row.total_open);
    const out: HubLine = {
        // negative = home favoured (betting convention)
        spread: spread === null ? null : spread === 0 ? 'Pick' : `${spread < 0 ? abbr.home : abbr.away} -${Math.abs(spread)}`,
        total,
        wp: homeWp === null ? null : homeWp >= 0.5 ? `${abbr.home} ${Math.round(homeWp * 100)}%` : `${abbr.away} ${Math.round((1 - homeWp) * 100)}%`,
        cover: winner === null || row.ats_result == null ? null : row.ats_result === 'push' ? 'Push' : `${abbr[row.ats_result]} covered`,
        upset: winner !== null && winner === underdog(homeWp, spread),
    };
    return out.spread === null && out.total === null && out.wp === null ? null : out;
}

/** The card's neutral-site and TV tags, from the scoreboard's own competition. */
export function hubTags(comp: Pick<ESPNCompetition, 'neutralSite' | 'broadcasts' | 'broadcast'>): string[] {
    const tv = [...new Set((comp.broadcasts ?? []).flatMap((b) => b.names ?? []))];
    return [...(comp.neutralSite ? ['Neutral site'] : []), ...(tv.length ? [`TV: ${tv.join(', ')}`] : comp.broadcast ? [`TV: ${comp.broadcast}`] : [])];
}

export interface HubLink { label: string; path: string; blurb?: string }

/** The index's words for the league pages it knows; a Header entry without one is listed by its label alone. */
const BLURBS: Record<string, string> = {
    '/scoreboard': 'Every game of any day, with win probability, four factors and shot charts.',
    '/players': "Every player's shooting for the season, with a shot chart for each.",
    '/teams': "Every team's shooting line, with a shot chart and roster for each.",
    '/scatter': 'Every player plotted on two shooting or volume numbers.',
    '/leaders': 'Who is shooting best over their last games, and who is most improved.',
    '/daily': 'Whose rating moved since the last update, and today\'s games.',
    '/standings': 'The standings, with playoff, play-in and lottery chances.',
    '/bracketology': 'The projected NCAA tournament field, the bubble and team sheets.',
    '/conferences': 'Every conference by rating, and each one\'s standings.',
    '/series': 'Every playoff series, game by game.',
    '/tournaments': 'NCAA and conference tournament runs by season.',
    '/best-games': 'The season\'s most exciting games.',
    '/coaches': 'Head coaches by career or season.',
    '/players/compare': 'Up to four players side by side.',
};

/**
 * The hub's page index: the league's Header pages that no flag gates (config.ts basketballPages: the top row, then Recent
 * Form and Scatter Plot from the menus), then the flagged ones `enabled` turns on and BLURBS has words for (the menus hold
 * the rest), so a page lands here when it lands in the Header. The featured team's
 * landing, /nba/roster (Nov 17, #458), is listed last; it keys off `featuredTeam`, since the Header has no entry for it (#438
 * dropped the Nets entry). To list another flagged menu entry, give it a blurb.
 */
export function hubIndex(league: BasketballLeague, enabled: (flag: string) => boolean = () => false): HubLink[] {
    const ft = BASKETBALL[league].featuredTeam;
    const base = basketballPages(league);
    const withBlurb = (m: { label: string; path: string }): HubLink => ({ ...m, ...(BLURBS[m.path] ? { blurb: BLURBS[m.path] } : {}) });
    return [
        ...base.map(withBlurb),
        ...(enabled('bball-leaderboards-v2') ? [{ label: 'Leaderboards', path: '/leaderboards', blurb: 'The season\'s ratings, ranked.' }] : []),
        ...basketballPages(league, enabled).filter((m) => BLURBS[m.path] && !base.some((b) => b.path === m.path)).map(withBlurb),
        ...(ft ? [{ label: ft.menuLabel, path: '/roster', blurb: `Shot charts and shooting lines for every ${ft.menuLabel} player this season.` }] : []),
    ];
}

/** BB-G48: the player_box columns a standout needs. */
export interface StandoutBoxRow {
    game_id: number | string; athlete_display_name: string;
    team_abbreviation: string | null; opponent_team_abbreviation: string | null; minutes: number | null;
    points: number | null; rebounds: number | null; assists: number | null;
    /** the producer's (sdv-db#418): one decimal, null for a line that did not play */
    game_score: number | null;
}
export interface Standout { gameId: string; name: string; team: string; opponent: string; line: string; gameScore: number }

/** The night's best `n` games by the producer's game score (ties: more points first), from a day's player_box rows; DNPs never count. */
export function standouts(rows: readonly StandoutBoxRow[], n = 5): Standout[] {
    return rows.filter((r) => Number(r.minutes ?? 0) > 0)
        .flatMap((r) => (r.game_score == null ? [] : [{ r, gs: Number(r.game_score) }]))
        .sort((a, b) => b.gs - a.gs || Number(b.r.points ?? 0) - Number(a.r.points ?? 0))
        .slice(0, n)
        .map(({ r, gs }) => ({
            gameId: String(r.game_id), name: r.athlete_display_name, team: r.team_abbreviation ?? '', opponent: r.opponent_team_abbreviation ?? '',
            line: `${r.points ?? 0} PTS, ${r.rebounds ?? 0} REB, ${r.assists ?? 0} AST`,
            gameScore: gs,
        }));
}

/** SVG polyline points (a 100 x 24 box, the home side's win probability rising up) for a game's play-by-play WP; null under two plays. */
export function sparkline(homeWp: readonly (number | null)[], maxPoints = 80): string | null {
    const wp = homeWp.filter((v): v is number => v != null && Number.isFinite(v));
    if (wp.length < 2) return null;
    const step = Math.max(1, Math.ceil(wp.length / maxPoints));
    const idx = wp.map((_, i) => i).filter((i) => i % step === 0 || i === wp.length - 1);
    return idx.map((i) => `${(i / (wp.length - 1) * 100).toFixed(1)},${((1 - Math.min(1, Math.max(0, wp[i]))) * 24).toFixed(1)}`).join(' ');
}

/** BB-G49: a player_war row (the stats id and team id of the league's player pages: stats.nba.com for the pros, ESPN for college). */
export interface WarRow { player_id: number | string; player_name: string; team_id: number | string | null; war: number | null; min: number | null }
export interface WarLeader { name: string; team: string; war: number; href: string | null }

/** The WAR board as rows of copy, best first, each linked to its player page. A row without a WAR number is left out. */
export function warLeaders(league: BasketballLeague, rows: readonly WarRow[]): WarLeader[] {
    const cfg = BASKETBALL[league];
    const pages = cfg.headerMenu.some((m) => m.path === '/players');
    return rows.filter((r) => r.war != null && Number.isFinite(Number(r.war))).sort((a, b) => Number(b.war) - Number(a.war)).map((r) => ({
        name: r.player_name,
        team: cfg.teams.all.find((t) => t.team_id === Number(r.team_id))?.tricode ?? '',
        war: Math.round(Number(r.war) * 10) / 10,
        href: pages && Number.isFinite(Number(r.player_id)) ? playerHref(Number(r.player_id), '', league) : null,
    }));
}

/** BB-G49: the schedule columns "follow a team" reads (the college ones also carry ESPN's poll rank, 99 = unranked). */
export interface FollowScheduleRow {
    game_id: number | string; game_date: string; season_type: number | null; type_abbreviation: string | null; status_type_name: string | null; status_type_completed: boolean | null;
    home_id: number | string; away_id: number | string; home_abbreviation: string | null; away_abbreviation: string | null;
    home_score: number | null; away_score: number | null; home_current_rank?: number | null; away_current_rank?: number | null;
}
interface FollowGame { id: string; date: string; opp: string; home: boolean; /** finals: 'W 112-104' */ result: string | null }
export interface FollowTeam {
    id: string; name: string; href: string | null; record: string | null;
    /** the pros' conference seed ('3rd in the West'), college's ESPN poll rank ('No. 7 in the poll', top 25 only) */
    rank: string | null;
    /** the team's place by our adjusted net rating ('12th in our team ratings') */
    rating: string | null;
    last: FollowGame | null; next: FollowGame | null;
}
/** BB-G49: the pros' latest season_standings snapshot (the official record and tiebreak seed), keyed by the stats.nba.com / stats.wnba.com team id */
export interface FollowStandingRow { team_id: number | string; conference: string | null; wins: number | null; losses: number | null; seed: number | null }
/** BB-G49: team_strength (stats.nba.com / stats.wnba.com team id for the pros, ESPN for college); adj_net_rtg_rank 1 = best */
export interface FollowStrengthRow { team_id: number | string; wins: number | null; losses: number | null; adj_net_rtg_rank: number | null }

const ordinal = (n: number) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
/** a game that will not be played as listed is never "next" */
const NOT_NEXT = /POSTPONED|CANCELED|FORFEIT|SUSPENDED/;
const wl = (r: { wins: number | null; losses: number | null } | undefined) => (r && r.wins != null && r.losses != null ? `${r.wins}-${r.losses}` : null);

/**
 * Every team the picker offers (the league's teams, college: the current D-I members), as of `today` (ESPN's day): its last final
 * on or before it and its next game on or after it (today's game while it is not final), from the schedule. The record, the rank
 * and the rating are the producer's: the pros' record and conference seed from season_standings, college's record from
 * team_strength and its ESPN poll rank from the latest regular-season schedule row, and everyone's adj_net_rtg_rank from team_strength.
 * A team the producer has no row for shows none of them.
 */
export function followTeams(league: BasketballLeague, rows: readonly FollowScheduleRow[], today: string,
    producer: { standings?: readonly FollowStandingRow[]; strength?: readonly FollowStrengthRow[] } = {}): FollowTeam[] {
    const cfg = BASKETBALL[league];
    const college = cfg.currentMembers != null;
    const members = new Set(cfg.currentMembers?.ids ?? []); // a college season is ~6,300 rows x 2 sides against 364 ids
    const known = (id: number) => (college ? members.has(id) : cfg.teams.byEspnId(id) != null);
    const standings = new Map((producer.standings ?? []).map((r) => [Number(r.team_id), r]));
    const strength = new Map((producer.strength ?? []).map((r) => [Number(r.team_id), r]));
    type Acc = { last: FollowGame | null; next: FollowGame | null; poll: number | null; nextPoll: number | null };
    const acc = new Map<number, Acc>();
    for (const g of [...rows].sort((a, b) => a.game_date.localeCompare(b.game_date))) {
        for (const home of [true, false]) {
            const id = Number(home ? g.home_id : g.away_id);
            if (!known(id)) continue;
            const a = acc.get(id) ?? { last: null, next: null, poll: null, nextPoll: null };
            acc.set(id, a);
            const opp = (home ? g.away_abbreviation : g.home_abbreviation) ?? '';
            const poll = Number(home ? g.home_current_rank : g.away_current_rank);
            const regular = Number(g.season_type) === 2;
            const final = g.status_type_completed === true && g.game_date <= today;
            if (final) {
                const us = Number(home ? g.home_score : g.away_score), them = Number(home ? g.away_score : g.home_score);
                a.last = { id: String(g.game_id), date: g.game_date, opp, home, result: `${us > them ? 'W' : us < them ? 'L' : 'T'} ${us}-${them}` };
                if (regular && Number.isFinite(poll)) a.poll = poll;
            } else if (!a.next && g.game_date >= today && !NOT_NEXT.test(g.status_type_name ?? '')) {
                a.next = { id: String(g.game_id), date: g.game_date, opp, home, result: null };
                if (regular && Number.isFinite(poll)) a.nextPoll = poll;
            }
        }
    }
    return [...acc.entries()].map(([id, a]) => {
        const seasonId = college ? id : cfg.teams.byEspnId(id)?.team_id; // the season tables' team id
        const st = seasonId == null ? undefined : standings.get(seasonId);
        const sr = seasonId == null ? undefined : strength.get(seasonId);
        const poll = a.nextPoll ?? a.poll;
        const rank = college
            ? (poll !== null && poll >= 1 && poll <= 25 ? `No. ${poll} in the poll` : null)
            : (st?.seed != null && st.conference ? `${ordinal(Number(st.seed))} in the ${st.conference}` : null);
        const rating = sr?.adj_net_rtg_rank != null ? `${ordinal(Number(sr.adj_net_rtg_rank))} in our team ratings` : null;
        return { id: String(id), name: cfg.teams.byEspnId(id)?.name ?? String(id), href: teamHrefFromEspn({ id }, league), record: wl(college ? sr : st), rank, rating, last: a.last, next: a.next };
    }).sort((x, y) => x.name.localeCompare(y.name));
}
