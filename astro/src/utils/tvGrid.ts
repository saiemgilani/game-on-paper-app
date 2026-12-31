/**
 * The week's TV schedule (/tv and /nfl/tv, 'football-tv-grid'): the scoreboard's games by day, network and kickoff window, Eastern time.
 * A game sits under its first national TV or streaming network, with any others named beside it.
 */
import type { ESPNScheduleEvent } from '../resources/espn';

/** Each window's first minute of the day. A kickoff after midnight belongs to the night before. */
export const WINDOWS = [
    { key: 'early', label: 'Early', from: 0 }, { key: 'afternoon', label: 'Afternoon', from: 15 * 60 },
    { key: 'evening', label: 'Evening', from: 18 * 60 }, { key: 'late', label: 'Late', from: 21 * 60 + 30 },
] as const;
const NIGHT_ENDS = 5 * 60;

export interface TvTeam { id: string; name: string; abbr: string; rank: number | null }
export interface TvGame { id: string; at: string; /** null: the kickoff is not set */ time: string | null; window: number; away: TvTeam; home: TvTeam; neutral: boolean; also: string[] }
/** The days still to come, today's included, and the ones already over. */
export const splitDays = (days: readonly TvDay[], now = new Date()): { next: TvDay[]; earlier: TvDay[] } => {
    const today = easternDay(now);
    return { next: days.filter((d) => d.key >= today), earlier: days.filter((d) => d.key < today) };
};

export interface TvDay { key: string; label: string; networks: { name: string; windows: TvGame[][] }[] }

const EASTERN = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function eastern(iso: string, set: boolean): { day: string; minute: number } {
    const p = Object.fromEntries(EASTERN.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    const minute = Number(p.hour) * 60 + Number(p.minute);
    const day = `${p.year}-${p.month}-${p.day}`;
    // a kickoff not set yet is stored at midnight of its own day
    if (minute >= NIGHT_ENDS || !set) return { day, minute };
    return { day: new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10), minute: minute + 24 * 60 };
}
/** The Eastern day a moment belongs to, as YYYY-MM-DD; up to 5 AM that is still the night before. */
export const easternDay = (at: Date): string => eastern(at.toISOString(), true).day;
const clock = (minute: number) => {
    const h = Math.floor(minute / 60) % 24, m = minute % 60;
    return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};

export function tvDays(events: readonly ESPNScheduleEvent[], league: 'cfb' | 'nfl' = 'cfb'): TvDay[] {
    const days = new Map<string, Map<string, TvGame[][]>>();
    for (const e of events) {
        const c = e.competitions?.[0];
        if (!c || !e.date) continue;
        const listed = (c.geoBroadcasts ?? []).filter((b) => ['1', '4'].includes(String(b.type?.id))).map((b) => b.media?.shortName);
        // the older shape: names only
        const names = listed.length ? listed : (c.broadcasts ?? []).flatMap((b) => (b as { names?: string[] }).names ?? [b.media?.shortName]);
        const [network = 'No network listed', ...also] = [...new Set(names.filter((n): n is string => Boolean(n)))];
        const side = (at: 'home' | 'away'): TvTeam => {
            const t = c.competitors.find((x) => x.homeAway === at)!;
            const rank = Number((t as { curatedRank?: { current?: number } }).curatedRank?.current);
            // ESPN gives an unranked team 99, or 0
            return { id: String(t.team.id), 
                // two NFL teams share New York, and two Los Angeles
                name: (league === 'nfl' ? t.team.shortDisplayName : t.team.location) ?? t.team.displayName, abbr: t.team.abbreviation ?? '', rank: rank >= 1 && rank <= 25 ? rank : null };
        };
        if (!c.competitors?.some((x) => x.homeAway === 'home') || !c.competitors.some((x) => x.homeAway === 'away')) continue;
        const set = (c as { timeValid?: boolean }).timeValid !== false;
        const { day, minute } = eastern(e.date, set);
        const window = set ? WINDOWS.findLastIndex((w) => minute >= w.from) : 0;
        const rows = days.get(day) ?? new Map<string, TvGame[][]>();
        days.set(day, rows);
        const cells = rows.get(network) ?? WINDOWS.map(() => []);
        rows.set(network, cells);
        cells[window].push({ id: String(e.id), at: e.date, time: set ? clock(minute) : null, window, away: side('away'), home: side('home'), neutral: Boolean(c.neutralSite), also });
    }
    const count = (w: TvGame[][]) => w.reduce((n, x) => n + x.length, 0);
    return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([key, rows]) => ({
        key, label: new Date(`${key}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }),
        // the busiest network first, and the games with none listed last
        networks: [...rows].sort(([a, x], [b, y]) => Number(a === 'No network listed') - Number(b === 'No network listed') || count(y) - count(x) || a.localeCompare(b))
            .map(([name, windows]) => ({ name, windows: windows.map((w) => w.sort((p, q) => p.at.localeCompare(q.at) || p.home.name.localeCompare(q.home.name))) })),
    }));
}
