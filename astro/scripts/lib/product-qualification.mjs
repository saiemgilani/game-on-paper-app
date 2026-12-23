import {
    isFootballTracker, latestPredictionSeason, predictionKey, scorePredictions,
} from '../../src/utils/predictionScores.ts';
import { footballSeason } from '../../src/utils/season.ts';
import {
    LAST_KNOWN_SEASON, MBB_LAST_KNOWN_SEASON, WBB_LAST_KNOWN_SEASON, WNBA_LAST_KNOWN_SEASON,
} from '../../src/nba/seasonRange.ts';

const basketball = {
    nba: LAST_KNOWN_SEASON, wnba: WNBA_LAST_KNOWN_SEASON, mbb: MBB_LAST_KNOWN_SEASON, wbb: WBB_LAST_KNOWN_SEASON,
};

export function trackedSeason(league, now, builtAt) {
    const latest = isFootballTracker(league) ? footballSeason(builtAt) : basketball[league];
    return latestPredictionSeason(league, now.getTime(), latest);
}

// Only consume metadata from this exact prediction prefix. A malformed page is
// unknown, never a zero-sized sample. Don't include identifiers in errors or output.
function validate(keys, league, season) {
    if (!Array.isArray(keys)) throw new Error('Invalid list');
    const seen = new Set();
    const timestamp = value => Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime());
    const points = value => Number.isSafeInteger(value) && value >= 0;
    return keys.map(key => {
        const r = key?.metadata;
        if (r?.v !== 1 || r.league !== league || r.season !== season || ![1, 2, 3].includes(r.seasonType)
            || typeof r.gameId !== 'string' || !/^[1-9]\d*$/.test(r.gameId)
            || key.name !== predictionKey(league, season, r.gameId) || seen.has(r.gameId)
            || typeof r.kickoff !== 'string' || !Number.isFinite(Date.parse(r.kickoff)) || !timestamp(r.at)
            || !Number.isFinite(r.margin) || !Number.isFinite(r.pHome) || r.pHome < 0 || r.pHome > 1
            || (r.final !== undefined && (!points(r.final?.home) || !points(r.final?.away)
                || !timestamp(r.final.at) || r.final.at < Math.max(Date.parse(r.kickoff), r.at)))) {
            throw new Error('Invalid or duplicate prediction');
        }
        seen.add(r.gameId);
        return r;
    });
}

export function predictionReport(keys, league, season) {
    const records = validate(keys, league, season).filter(r => r.seasonType !== 1);
    const { byWeek: _weeks, ...scores } = scorePredictions(records);
    const postseason = scorePredictions(records.filter(r => r.seasonType === 3));
    return {
        league, season, records: keys.length, preseason: keys.length - records.length, ...scores,
        postseason: { scored: postseason.scored, pending: postseason.pending, excluded: postseason.excluded, brier: postseason.brier },
    };
}

// A missing producer build is different from an unverifiable response. The
// presence of served rows alone cannot certify producer team coverage.
export function coachReport({ league, season, regular, control, sources, incomplete }) {
    const { coach_seasons, ncaa_rapm } = sources;
    const states = [regular.coach_seasons, regular.ncaa_rapm];
    const state = incomplete || states.includes('unavailable') ? 'unavailable'
        : states.includes('missing') ? 'missing' : states.includes('waiting') ? 'waiting' : 'present';
    return { league, season, control, state, regular, coaches: coach_seasons, rapm: ncaa_rapm };
}

export function assetState(http, expected, actual) {
    if (http === 404 || http === 410) return 'missing';
    if (http !== 200) return 'unavailable';
    return expected.replaceAll('\r\n', '\n') === actual.replaceAll('\r\n', '\n') ? 'match' : 'mismatch';
}
