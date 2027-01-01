/**
 * Page-side step of the availability reports (/availability, 'cfb-availability'). The view from the URL, the reads and the cache policy run in
 * the page frontmatter while the response headers are open. A read that failed is `null` in the props: the page answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveAvailability } from '../resources/availability';
import { REPORTERS, STATUSES, availabilityBoard, filterGames, statusKey, type AvailabilityBoard, type AvailabilityWeek, type ReporterCode, type Status } from '../utils/availability';
import { METRIC_YEAR } from '../utils/constants';
import { setCache, uncacheable } from './basketball/cache';
import { failed } from './programBoards';

/** Short: a report posted an hour before kickoff has to show before kickoff. */
const HOLD = { maxAge: 5 * 60, swr: 5 * 60, tags: ['season'] };
/** Past this, the page says a newer report may be out. */
const OLD_MS = 3 * 60 * 60_000;
export const ALL_WEEKS = 'all';

export interface AvailabilityProps {
    season: number;
    /** null: the read failed. undefined: no report this season yet */
    board: AvailabilityBoard | null | undefined;
    /** the picked week's key, or ALL_WEEKS: one team's whole season, which is how a picked team opens */
    week: string; code: ReporterCode | null; team: number | null; status: Status | null;
    /** what those leave, a section a week */
    shown: AvailabilityWeek[];
    /** every team on a report this season, by name */
    teams: { id: number; name: string }[];
    readAt: number; old: boolean;
    /** publishers the newest check could not read */
    behind: ReporterCode[];
}

export async function prepareAvailability(Astro: AstroGlobal): Promise<AvailabilityProps> {
    Astro.locals.league = 'cfb';
    const q = Astro.url.searchParams, season = METRIC_YEAR, now = Date.now();
    const none = { season, week: '', code: null, team: null, status: null, shown: [], teams: [], readAt: 0, old: false, behind: [] };
    try {
        const { reporters, schedule, readAt, behind } = await retrieveAvailability(season, now);
        const board = availabilityBoard(reporters, schedule, now);
        if (!board) { uncacheable(Astro); return { ...none, board: undefined }; }
        setCache(Astro, HOLD);
        const listed = new Map(board.weeks.flatMap((w) => w.games).flatMap((g) => [g.home, g.away]).filter((t) => t.id !== null && t.players !== null).map((t) => [t.id!, t.name]));
        const teams = [...listed].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
        const team = teams.find((t) => String(t.id) === q.get('team'))?.id ?? null;
        const code = REPORTERS.find((r) => r.code === q.get('conference'))?.code ?? null;
        const status = STATUSES.find((s) => statusKey(s) === q.get('status')) ?? null;
        // one team's season fits a page; everybody's does not, so only a picked team has "all weeks"
        const week = board.weeks.find((w) => w.key === q.get('week'))?.key ?? (team === null ? board.opening : ALL_WEEKS);
        // "Coming up" repeats games of the newest weeks
        const from = week === ALL_WEEKS ? board.weeks.filter((w) => !w.upcoming) : board.weeks.filter((w) => w.key === week);
        const shown = from.map((w) => ({ ...w, games: filterGames(w.games, { code, team, status }) })).filter((w) => w.games.length);
        return { season, board, week, code, team, status, shown, teams, readAt, old: now - readAt > OLD_MS, behind };
    } catch (e) {
        return { ...none, board: failed(Astro, `the ${season} availability reports`, e) };
    }
}
