import { isFootballTracker, isLeakFree, matchesPredictionTeams } from '../../src/utils/predictionScores.ts';

const sports = {
    cfb: 'football/college-football', nfl: 'football/nfl', nba: 'basketball/nba', wnba: 'basketball/wnba',
    mbb: 'basketball/mens-college-basketball', wbb: 'basketball/womens-college-basketball',
};

// Contact ESPN only for public event IDs explicitly supplied by the operator.
// Never derive a request URL from KV, or include the identifiers in the report.
export function finalRequests(args) {
    if (args.length > 20 || new Set(args).size !== args.length) return null;
    const requests = [];
    for (const arg of args) {
        const match = /^([a-z]+)\/([1-9]\d*)$/.exec(arg);
        if (!match || !Object.hasOwn(sports, match[1]) || !Number.isSafeInteger(Number(match[2]))) return null;
        const [, league, gameId] = match;
        const url = 'https://site.api.espn.com/apis/site/v2/sports/' + sports[league] + '/summary?event=' + gameId;
        requests.push({ league, gameId, url, input: requests.length + 1 });
    }
    return requests;
}

export async function readFinal(request) {
    const { gameId, url, input } = request;
    try {
        const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
        if (res.ok) return { gameId, input, header: (await res.json()).header };
    } catch { /* Do not echo URLs or failed bodies. */ }
    return { gameId, input, header: null };
}

export function sameTeams(record, row) {
    return Number.isSafeInteger(row.home_id) && Number.isSafeInteger(row.away_id)
        && matchesPredictionTeams(record, row.home_id, row.away_id);
}

// Called only after metadata validation and two matching, complete schedule reads.
// A review action is never a patch. Do not expose probabilities or source records.
export function reviewFinal({ input, gameId, header }, record, schedule, stamp) {
    const unknown = { input, state: 'unavailable', action: 'verify-sources' };
    const game = header?.competitions?.[0];
    if (!record?.final || record.gameId !== gameId || !isLeakFree(record) || ![2, 3].includes(record.seasonType)
        || header?.id !== gameId || header.season?.year !== record.season || header.season.type !== record.seasonType
        || !Array.isArray(header.competitions) || header.competitions.length !== 1 || game?.id !== gameId
        || game.status?.type?.completed !== true || game.status.type.name !== 'STATUS_FINAL'
        || typeof game.date !== 'string' || Date.parse(game.date) !== Date.parse(record.kickoff)
        || !Array.isArray(game.competitors) || game.competitors.length !== 2
        || !stamp || !Number.isFinite(Date.parse(stamp))) return unknown;

    const football = isFootballTracker(record.league);
    const row = schedule.find(r => String(football ? r.game_id : r.id) === gameId);
    if (row && (!sameTeams(record, row) || (football ? row.status : row.status_type_name) !== 'STATUS_FINAL'
        || (football ? row.season_type_id : row.season_type) !== record.seasonType)) return unknown;
    let storedAgrees = true, scheduleAgrees = true;
    for (const side of ['home', 'away']) {
        const club = game.competitors.find(c => c?.homeAway === side);
        if (!club || !/^[1-9]\d*$/.test(club.team?.id) || club.team.id !== record[side]?.id
            || typeof club.score !== 'string' || !/^(0|[1-9]\d*)$/.test(club.score) || !Number.isSafeInteger(Number(club.score))) return unknown;
        if (Number(club.score) !== record.final[side]) storedAgrees = false;
        if (row) {
            const score = row[side + (football ? '_points' : '_score')];
            if (score === null) return unknown;
            if (score !== Number(club.score)) scheduleAgrees = false;
        }
    }
    if (record.home.id === record.away.id) return unknown;
    const beforeStart = Date.parse(stamp) < Date.parse(record.kickoff);
    if (row && beforeStart) return unknown;
    if (!row && storedAgrees && beforeStart) return { input, state: 'mismatch', action: 'await-schedule' };
    if (storedAgrees && row && scheduleAgrees) return { input, state: 'checked', action: 'none' };
    if (storedAgrees) return { input, state: 'mismatch', action: 'review-schedule' };
    if (row && scheduleAgrees) return { input, state: 'mismatch', action: 'review-settlement' };
    return { input, state: 'mismatch', action: 'verify-sources' };
}
