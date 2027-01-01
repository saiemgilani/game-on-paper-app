/**
 * The reads behind the availability reports (/availability, 'cfb-availability'): the conferences' public reports, asked of their vendor the way
 * its own public page asks (utils/availability.ts says what they hold), and the season's schedule.
 *
 * There is no scheduled job: a view reads again when the saved copy has aged, one reader at a time as far as KV can tell. Each publisher stands
 * alone: when one cannot be read its last copy serves on, for three days at most, so a report that was taken down does not live on here.
 */
import { env } from 'cloudflare:workers';
import { readSeason } from './playerScores';
import { AVAILABILITY_SCHEDULE_COLUMNS, REPORTERS, UnexpectedReport, archiveRows, isErrorAnswer, postedGames, type AvailabilityScheduleRow, type Reporter, type ReporterCode } from '../utils/availability';
import { safeCachePut } from '../utils/misc';

/** Only the routes the vendor serves to anyone; its others need an account. */
type Route = 'get-archive-public' | 'get-publish-public';
const API = 'https://app.hdintelligence.com/api';
const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** For both tries together. An archive nobody has asked for lately takes up to 7 seconds. */
const TIMEOUT_MS = 12_000;
/** Reports come out in the three days before a game. */
const NEAR_MS = 72 * HOUR, PLAYING_MS = 4 * HOUR;
const KEEP_MS = 72 * HOUR;
/** KV's shortest life for a key: after a read that failed outright, the next try waits this long too. */
const CLAIM_S = 60;

interface Saved { checkedAt: number; reporters: Reporter[] }
export interface AvailabilityRead {
    reporters: Reporter[];
    /** publishers the newest check could not read: shown from an older copy, or missing */
    behind: ReporterCode[];
    /** when the newest copy of any publisher was read */
    readAt: number;
    schedule: AvailabilityScheduleRow[];
}

async function ask(route: Route, code: ReporterCode, signal = AbortSignal.timeout(TIMEOUT_MS), again = true): Promise<unknown> {
    const res = await fetch(`${API}/${route}`, {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'game-on-paper' },
        body: JSON.stringify({ sport: 'Football', organization: code, conference: code }),
    });
    if (!res.ok) throw new Error(`${route} answered ${res.status}`);
    const body: unknown = await res.json();
    if (!isErrorAnswer(body)) return body;
    if (again) return ask(route, code, signal, false);
    throw new Error(`${route} answered an error`);
}

async function readReporter(code: ReporterCode, season: number, had: Reporter | undefined, now: number): Promise<Reporter> {
    const [archive, posted] = await Promise.all([ask('get-archive-public', code), ask('get-publish-public', code)]);
    const rows = archiveRows(archive, season);
    if (!rows.length && had?.rows.length) throw new UnexpectedReport('an archive that lost its season');
    return { code, readAt: now, rows, posted: postedGames(posted, rows) };
}

/** What every publisher shows now, each one's saved copy standing in when it cannot be read. */
async function readAll(season: number, saved: Saved | null, now: number): Promise<Saved> {
    const reporters = await Promise.all(REPORTERS.map(async ({ code }) => {
        const had = saved?.reporters.find((r) => r.code === code);
        try {
            return await readReporter(code, season, had, now);
        } catch (e) {
            // never the answer itself: it names players
            console.error(`[availability] ${code}: ${e instanceof UnexpectedReport || !(e instanceof SyntaxError) ? (e as Error).message : 'not JSON'}`);
            return had && now - had.readAt < KEEP_MS ? had : null;
        }
    }));
    return { checkedAt: now, reporters: reporters.filter((r) => r !== null) };
}

const nearGame = (schedule: readonly AvailabilityScheduleRow[], now: number) => schedule.some((g) => {
    const until = Date.parse(g.start_date) - now;
    return until < NEAR_MS && until > -PLAYING_MS;
});

/** The season's reports and schedule. Throws when neither a read nor a saved copy gives any report. */
export async function retrieveAvailability(season: number, now = Date.now()): Promise<AvailabilityRead> {
    const kv = env.SDV_API_CACHE, key = `cfb:availability:v1:${season}`, claim = `${key}:reading`;
    const [schedule, saved] = await Promise.all([
        readSeason<AvailabilityScheduleRow>('schedule', season, AVAILABILITY_SCHEDULE_COLUMNS, { fbs_participant: 'true' }),
        kv.get(key, 'json').catch(() => null) as Promise<Saved | null>,
    ]);
    let shown = saved;
    if (!saved || now - saved.checkedAt > (nearGame(schedule, now) ? 15 * MINUTE : HOUR)) {
        if (!await kv.get(claim).catch(() => null)) {
            await safeCachePut(kv, claim, '1', CLAIM_S);
            shown = await readAll(season, saved, now);
            if (shown.reporters.length) await safeCachePut(kv, key, JSON.stringify(shown), KEEP_MS / 1000);
        }
    }
    if (!shown?.reporters.length) throw new Error('no availability report could be read');
    const { reporters, checkedAt } = shown;
    return { reporters, schedule, readAt: Math.max(...reporters.map((r) => r.readAt)), behind: REPORTERS.map((r) => r.code).filter((c) => reporters.find((r) => r.code === c)?.readAt !== checkedAt) };
}
