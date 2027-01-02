/**
 * College football availability reports (/availability, 'cfb-availability', ACC-2026-0569): what a school told its conference about who can
 * play, as the conference published it. The conferences' vendor, HD Intelligence, serves each report on a public page: the season's archive
 * (every listed player's status in each report before a game) and the report posted now (positions, kickoff, when it was posted).
 *
 * Only what was published is kept: player, number, position, team, game, status. A report gives no reason, so none is shown or guessed. A
 * player who is simply available is listed only if an earlier report on the same game said otherwise, which is the archive's own rule, and
 * the posted report's "Exempt" players are left out, as its public page leaves them out.
 */
export const REPORT_STAGES = ['Initial', 'Update 1', 'Update 2', 'Game Day'] as const;
const STAGE_NAME = { 'Initial': 'Initial report', 'Update 1': 'Update 1', 'Update 2': 'Update 2', 'Game Day': 'Game day report' } as const;
/** In the order a report prints them. A status outside this list fails the read: the page never relabels one. */
export const STATUSES = ['Out', 'Out - (1st Half)', 'Doubtful', 'Questionable', 'Game Time Decision', 'Probable', 'Exempt', 'Available'] as const;
export type Status = (typeof STATUSES)[number];
const NOT_LISTED = '-';

/** The vendor's code for each publisher, and what the page calls it. */
export const REPORTERS = [
    { code: 'CFP', name: 'Playoff' }, { code: 'ACC', name: 'ACC' }, { code: 'American', name: 'American' }, { code: 'B10', name: 'Big Ten' },
    { code: 'B12', name: 'Big 12' }, { code: 'MAC', name: 'MAC' }, { code: 'SEC', name: 'SEC' },
] as const;
export type ReporterCode = (typeof REPORTERS)[number]['code'];
export const reporterName = (code: ReporterCode) => REPORTERS.find((r) => r.code === code)!.name;
/** The public page the rows of a reporter came from: the report posted now, or the season's archive. */
export const sourceUrl = (code: ReporterCode, type: 'report' | 'archive') => `https://app.hdintelligence.com/?conf=${code}&sport=Football&type=${type}&source=${code}`;

/** One player on one game's reports. `s`: the status in each of REPORT_STAGES, null where the player was not listed or it is not out yet. */
export interface ArchiveRow { date: string; week: string; team: string; opponent: string; home: boolean; player: string; number: string; s: (Status | null)[] }
/** One team on a report posted now. `listed` null: the report is not out yet. */
export interface PostedTeam { team: string; listed: { player: string; number: string; position: string; status: Status }[] | null }
/** `type`: which of the game's reports it is. `at`: when it was posted, or is due while it is pending. */
export interface PostedGame { date: string; kickoff: string | null; type: string; at: string | null; teams: PostedTeam[] }
export interface Reporter { code: ReporterCode; readAt: number; rows: ArchiveRow[]; posted: PostedGame[] }

export class UnexpectedReport extends Error {}
const text = (v: unknown, what: string): string => {
    if (typeof v !== 'string' || !v.trim()) throw new UnexpectedReport(`a report without its ${what}`);
    return v.trim();
};
const status = (v: unknown): Status | null => {
    if (v === undefined || v === null || v === '' || v === NOT_LISTED) return null;
    if (!STATUSES.includes(v as Status)) throw new UnexpectedReport(`unknown status ${JSON.stringify(v)}`);
    return v as Status;
};
/** A report shows both Miamis as "Miami"; its other name for the team says which. */
const school = (display: string, formal: unknown) => (display === 'Miami' && String(formal ?? '').endsWith('Miami (OH)') ? 'Miami (OH)' : display);
/** The vendor's error answer comes under HTTP 200: `[{"error": "..."}, 400]`. It is often gone on the next try. */
export const isErrorAnswer = (body: unknown): boolean => Array.isArray(body) && typeof body[0] === 'object' && body[0] !== null && 'error' in body[0];

/** The archive's answer, for games of `season` (August to January). */
export function archiveRows(body: unknown, season: number): ArchiveRow[] {
    const data = (body as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) throw new UnexpectedReport('an archive without its rows');
    return data.map((r: Record<string, unknown>) => {
        const day = new Date(text(r.Week, 'date'));
        if (Number.isNaN(day.getTime())) throw new UnexpectedReport(`unreadable date ${JSON.stringify(r.Week)}`);
        const opponent = /^(at|vs\.) (.+)$/.exec(text(r.OpponentDisplay, 'opponent'));
        if (!opponent) throw new UnexpectedReport(`unreadable opponent ${JSON.stringify(r.OpponentDisplay)}`);
        return {
            date: day.toISOString().slice(0, 10), week: text(r.WeekLabel, 'week'), team: school(text(r.TeamDisplay, 'team'), r.Team), opponent: school(opponent[2], r.Opponent), home: opponent[1] === 'vs.',
            player: text(r.Player, 'player'), number: String(r.Number ?? '').replace('#', '').trim(), s: REPORT_STAGES.map((k) => status(r[k])),
        };
    }).filter((r) => r.date >= `${season}-08-01` && r.date < `${season + 1}-07-01`);
}

const ZONES: Record<string, string> = { ET: 'America/New_York', CT: 'America/Chicago', MT: 'America/Denver', PT: 'America/Los_Angeles' };
/** A wall-clock time in a report's own zone as an instant; null when a part is missing. */
export function zonedInstant(date: unknown, time: unknown, zone: unknown): string | null {
    const timeZone = ZONES[String(zone)];
    if (!timeZone || !/^\d{4}-\d\d-\d\d$/.test(String(date)) || !/^\d\d:\d\d:\d\d$/.test(String(time))) return null;
    const wall = Date.parse(`${date}T${time}Z`);
    const shown = (t: number) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(t).map((x) => [x.type, x.value]));
        return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
    };
    // the offset at the first guess, then at the instant it gives: right on both sides of a clock change
    const first = wall - (shown(wall) - wall);
    return new Date(wall - (shown(first) - first)).toISOString();
}

/**
 * The report posted now: `{}` when nothing is, else one entry a game. It lists whole rosters, so a player who is available is kept only when
 * the archive has them on the same day's game, for the position. Its logos and colors are dropped.
 */
export function postedGames(body: unknown, archive: readonly ArchiveRow[]): PostedGame[] {
    const known = new Set(archive.map((r) => [r.date, r.number, nameKey(r.player)].join(':')));
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new UnexpectedReport('a posted report that is not an object');
    return Object.values(body).filter((g): g is Record<string, any> => typeof g === 'object' && g !== null && Array.isArray(g.games)).map((g) => {
        const type = text(g.ReportType, 'type'), pending = type === 'Report Pending';
        return {
            date: text(g.footer?.date, 'game date'), kickoff: zonedInstant(g.footer?.date, g.footer?.time, g.conferenceTimeZone), type,
            at: zonedInstant(g.publishDate, g.postedTime, g.conferenceTimeZone),
            teams: g.games.map((t: Record<string, any>) => ({
                team: school(text(t.teamDisplayName, 'team'), t.teamName),
                listed: pending ? null : (t.rows as Record<string, unknown>[]).map((r) => ({ name: /^(\S+) #(\S*) (.+)$/.exec(text(r.name, 'player')), status: status(r.status) }))
                    .filter((r) => r.status !== null && (r.status !== 'Available' && r.status !== 'Exempt' || (r.name && known.has([g.footer.date, r.name[2], nameKey(r.name[3])].join(':')))))
                    .map((r) => {
                        if (!r.name) throw new UnexpectedReport('a posted player without position and number');
                        return { position: r.name[1], number: r.name[2], player: r.name[3], status: r.status! };
                    }),
            })),
        };
    });
}

/** The schedule columns the page reads: they give a report's teams their ids and its game a page. */
export const AVAILABILITY_SCHEDULE_COLUMNS = 'game_id,season,start_date,start_time_tbd,completed,neutral_site,home_id,home_team,home_division,away_id,away_team,away_division';
export interface AvailabilityScheduleRow {
    game_id: number; season: number; start_date: string; start_time_tbd: boolean | null; completed: boolean | null; neutral_site: boolean | null;
    home_id: number; home_team: string; home_division: string | null; away_id: number; away_team: string; away_division: string | null;
}

export interface PlayerLine {
    player: string; number: string; position: string | null; first: Status | null; latest: Status | null;
    /** the posted report's status, where the archive does not hold that report yet */
    posted?: Status;
}
/** `players` null: the team's report is not out yet. Empty: its report lists nobody. */
export interface TeamReport { id: number | null; name: string; players: PlayerLine[] | null }
export interface GameReport {
    key: string; gameId: number | null; date: string;
    /** null: the schedule has no time for it */
    kickoff: string | null; neutral: boolean; started: boolean; week: string; code: ReporterCode;
    /** the newest report on the game ("Update 2"), null while none is out */
    stage: string | null;
    /** when that report was posted; `due`: when the first one is, while none is out */
    postedAt: string | null; due: string | null;
    away: TeamReport; home: TeamReport;
}
/** `upcoming`: the games still to come, which are in their own weeks too. */
export interface AvailabilityWeek { key: string; label: string; upcoming: boolean; games: GameReport[] }
export interface AvailabilityBoard {
    weeks: AvailabilityWeek[]; opening: string;
    /** FBS teams on any report this season, and every FBS team on the schedule */
    teams: number; fbs: number;
}

export const UPCOMING = 'upcoming';
const nameKey = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9&]/g, '');
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** A status in the address bar: "out-1st-half". */
export const statusKey = (s: Status): string => slug(s);
/** A status as the page prints it: "Out (1st half)". */
export const statusText = (s: Status): string => (s === 'Out - (1st Half)' ? 'Out (1st half)' : s === 'Game Time Decision' ? 'Game time decision' : s);
const eastern = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** A game counts as coming up until this long after kickoff, so its last report is easy to find while it is played. */
const PLAYING_MS = 4 * 60 * 60_000;
const byStatus = (a: PlayerLine, b: PlayerLine) => {
    const rank = (s: Status | null) => (s === null ? STATUSES.length : STATUSES.indexOf(s));
    return rank(a.latest) - rank(b.latest) || a.player.localeCompare(b.player);
};

/** Every game with a report, by week, the newest week first, after the games still to come. Null: no report yet this season. */
export function availabilityBoard(reporters: readonly Reporter[], schedule: readonly AvailabilityScheduleRow[], now: number): AvailabilityBoard | null {
    const ids = new Map<string, number>(), fbs = new Set<number>(), slate = new Map<string, AvailabilityScheduleRow>();
    for (const g of schedule) {
        for (const [id, name, division] of [[g.home_id, g.home_team, g.home_division], [g.away_id, g.away_team, g.away_division]] as const) {
            ids.set(nameKey(name), Number(id));
            if (division === 'fbs') fbs.add(Number(id));
        }
        const day = eastern.format(new Date(g.start_date));
        for (const id of [g.home_id, g.away_id]) slate.set(`${day}:${id}`, g);
    }
    const idOf = (name: string) => ids.get(nameKey(name)) ?? null;
    /** The game a team plays on a date, else a key of the two names, so a game missing from the schedule still shows once. */
    const find = (date: string, a: string, b: string) => {
        const game = [a, b].map((t) => slate.get(`${date}:${idOf(t)}`)).find((g) => g);
        return { game, key: game ? String(game.game_id) : [date, ...[nameKey(a), nameKey(b)].sort()].join(':') };
    };
    const games = new Map<string, GameReport & { rows: ArchiveRow[] }>();
    const open = (code: ReporterCode, date: string, week: string, homeName: string, awayName: string) => {
        const { game, key } = find(date, homeName, awayName), at = `${code}:${key}`, had = games.get(at);
        if (had) return had;
        const kickoff = game && !game.start_time_tbd ? new Date(game.start_date).toISOString() : null;
        const side = (id: number | undefined, name: string): TeamReport => ({ id: id === undefined ? idOf(name) : Number(id), name, players: null });
        const made = {
            key: at, gameId: game ? Number(game.game_id) : null, date, kickoff, neutral: game?.neutral_site === true, week, code, stage: null, postedAt: null, due: null, rows: [],
            started: kickoff ? Date.parse(kickoff) <= now : date < eastern.format(now), home: side(game?.home_id, game?.home_team ?? homeName), away: side(game?.away_id, game?.away_team ?? awayName),
        };
        games.set(at, made);
        return made;
    };
    for (const { code, rows, posted } of reporters) {
        for (const r of rows) open(code, r.date, r.week, r.home ? r.team : r.opponent, r.home ? r.opponent : r.team).rows.push(r);
        for (const p of posted) {
            if (p.teams.length === 0) continue;
            const week = rows.find((r) => r.date === p.date)?.week ?? (rows.at(-1)?.week || 'Games');
            // a report on one team names no opponent: the schedule does
            const [a, b] = [p.teams[0].team, p.teams[1]?.team ?? ''], g = open(code, p.date, week, b || a, b ? a : '');
            g.kickoff ??= p.kickoff;
            const pending = p.teams.every((t) => t.listed === null);
            if (pending) { if (!g.rows.length) g.due = p.at; continue; }
            g.stage = STAGE_NAME[p.type as keyof typeof STAGE_NAME] ?? p.type;
            g.postedAt = p.at;
            for (const t of p.teams) {
                const side = [g.home, g.away].find((s) => (s.id !== null && s.id === idOf(t.team)) || nameKey(s.name) === nameKey(t.team));
                if (side && t.listed) side.players = t.listed.map(({ status: latest, ...l }) => ({ ...l, first: null, latest }));
            }
        }
    }
    const on = new Set<number>();
    for (const g of games.values()) {
        // the newest report on the game: the last stage that gives anybody a status
        const last = REPORT_STAGES.findLastIndex((_, i) => g.rows.some((r) => r.s[i] !== null));
        if (last >= 0) g.stage ??= STAGE_NAME[REPORT_STAGES[last]];
        // a posted report the archive is already past has nothing to add
        const current = REPORT_STAGES.findIndex((r) => STAGE_NAME[r] === g.stage) >= last;
        for (const side of [g.home, g.away]) {
            const rows = g.rows.filter((r) => idOf(r.team) === side.id || nameKey(r.team) === nameKey(side.name)), posted = side.players;
            if (rows.length) {
                side.players = rows.map((r) => {
                    const now = posted?.find((p) => p.number === r.number && nameKey(p.player) === nameKey(r.player));
                    return { player: r.player, number: r.number, position: now?.position ?? null, first: r.s.find((s) => s !== null) ?? null, latest: r.s[last], ...(current && now?.latest && now.latest !== r.s[last] && { posted: now.latest }) };
                });
                // on the posted report and not in the archive yet
                for (const p of posted ?? []) if (!rows.some((r) => r.number === p.number && nameKey(r.player) === nameKey(p.player))) side.players.push(p);
            }
            side.players?.sort(byStatus);
            if (side.players && side.id !== null && fbs.has(side.id)) on.add(side.id);
        }
    }
    const all: GameReport[] = [...games.values()].map(({ rows: _, ...g }) => g);
    if (!all.length) return null;
    const time = (g: GameReport) => (g.kickoff ? Date.parse(g.kickoff) : Date.parse(`${g.date}T16:00:00Z`));
    all.sort((a, b) => time(a) - time(b) || a.home.name.localeCompare(b.home.name));
    const weeks = new Map<string, AvailabilityWeek>();
    for (const g of all) {
        const key = slug(g.week);
        if (!weeks.has(key)) weeks.set(key, { key, label: g.week, upcoming: false, games: [] });
        weeks.get(key)!.games.push(g);
    }
    const past = [...weeks.values()].sort((a, b) => time(b.games.at(-1)!) - time(a.games.at(-1)!));
    const next = all.filter((g) => time(g) + PLAYING_MS > now);
    return { weeks: [...(next.length ? [{ key: UPCOMING, label: 'Coming up', upcoming: true, games: next }] : []), ...past], opening: next.length ? UPCOMING : past[0].key, teams: on.size, fbs: fbs.size };
}

/** The games of a week a reader's filters leave: a reporter, a team, one latest status. */
export function filterGames(games: readonly GameReport[], by: { code: ReporterCode | null; team: number | null; status: Status | null }): GameReport[] {
    return games.filter((g) => (!by.code || g.code === by.code) && (by.team === null || g.home.id === by.team || g.away.id === by.team)).flatMap((g) => {
        if (!by.status) return [g];
        const only = (t: TeamReport): TeamReport => ({ ...t, players: t.players?.filter((p) => p.latest === by.status) ?? null });
        const kept = { ...g, away: only(g.away), home: only(g.home) };
        return kept.away.players?.length || kept.home.players?.length ? [kept] : [];
    });
}

/** Marks are for a game still to come or played this recently: past a bye week, an old report says nothing about today. */
const MARKS_MS = 14 * 24 * 60 * 60_000;
/** A player on the newest report: the line, and the roster ids it can be about. */
export interface TeamMarks {
    gameId: number | null; date: string; started: boolean; stage: string | null; code: ReporterCode;
    /** status by roster id, without the players listed as available or exempt */
    marks: Map<string, Status>;
    /** listed as out or in doubt, and not found on the roster */
    missing: number;
}
/** A report writes a nickname in quotes and often leaves a suffix off: Derek "DJ" Fields, and Demetrius Freeney for a Jr. */
const rosterKey = (t: string) => nameKey(t.replace(/"[^"]*"|\u201c[^\u201d]*\u201d/g, '').replace(/[\s,]+(jr|sr|ii|iii|iv|v)\.?\s*$/i, ''));

/**
 * A team's newest report laid over its roster (/team/<id>/roster, ACC-2026-0558). A line is a player's when the name and number both match, or
 * when the name alone is one player on each side; anything else is counted as missing, never guessed. Null: no recent report.
 */
export function teamMarks(board: AvailabilityBoard | null, teamId: number, roster: readonly { id: string; name: string; jersey: string | null }[], now: number): TeamMarks | null {
    const time = (g: GameReport) => Date.parse(g.kickoff ?? `${g.date}T16:00:00Z`);
    const side = (g: GameReport) => (g.home.id === teamId ? g.home : g.away);
    const games = (board?.weeks ?? []).filter((w) => !w.upcoming).flatMap((w) => w.games).filter((g) => (g.home.id === teamId || g.away.id === teamId) && side(g).players !== null);
    const game = games.sort((a, b) => time(b) - time(a))[0];
    if (!game || now - time(game) > MARKS_MS) return null;
    // the posted report's own status wins: right after it goes up, the archive can still hold the report before it
    const listed = side(game).players!.map((p) => ({ ...p, latest: p.posted ?? p.latest }));
    const lines = listed.filter((p) => p.latest !== null && p.latest !== 'Available' && p.latest !== 'Exempt');
    const named = (key: string) => roster.filter((r) => rosterKey(r.name) === key);
    const marks = new Map<string, Status>();
    let missing = 0;
    for (const p of lines) {
        const key = rosterKey(p.player), same = named(key), numbered = same.filter((r) => r.jersey === p.number);
        const who = numbered.length === 1 ? numbered[0] : same.length === 1 && listed.filter((l) => rosterKey(l.player) === key).length === 1 ? same[0] : null;
        if (who) marks.set(who.id, p.latest!);
        else missing++;
    }
    return { gameId: game.gameId, date: game.date, started: game.started, stage: game.stage, code: game.code, marks, missing };
}
