// sdv-db/season_products.py prints this exact line BEFORE applying its 95%
// gate. A match is a count check, never proof that a build was published.
// Do not copy log lines, paths or identifiers into qualification output.
export function coachCoverage(report, log) {
    const lines = log.split(/\r?\n/);
    return ['mbb', 'wbb'].map(league => {
        const rows = Array.isArray(report?.college) ? report.college.filter(r => r?.league === league && r.control === false) : [];
        const unavailable = { league, state: 'unavailable', check: 'Verify a single explicit season and its producer counts' };
        const current = rows[0];
        if (rows.length !== 1 || !['present', 'missing'].includes(current.state)
            || !Number.isSafeInteger(current.season) || current.season < 2000 || current.season > 2100
            || current.coaches?.http !== 200 || !Number.isSafeInteger(current.coaches.rows) || current.coaches.rows < 0
            || !['present', 'missing'].includes(current.regular?.coach_seasons)
            || !current.regular.firstCompleted || current.regular.ncaa_rapm !== 'present') return unavailable;
        const prefix = league + ' coach_seasons ' + current.season + ': ';
        const matches = lines.filter(line => line.startsWith(prefix));
        if (matches.length !== 1) return unavailable;
        const counts = /^(0|[1-9]\d{0,4}) of ([1-9]\d{0,4}) carded teams kept a coach$/.exec(matches[0].slice(prefix.length));
        if (!counts) return unavailable;
        const kept = Number(counts[1]), carded = Number(counts[2]);
        if (kept > carded) return unavailable;
        const summary = { league, season: current.season, cardSeasons: [current.season - 1, current.season],
            kept, carded, served: current.coaches.rows, minimum: Math.ceil(carded * 95 / 100) };
        if (kept < summary.minimum) return { ...summary, state: 'below-floor', check: 'Verify card capture timing and schedule completeness' };
        if (current.coaches.rows !== kept || current.regular.coach_seasons !== 'present')
            return { ...summary, state: 'mismatch', check: 'Confirm that the explicit season was published and ingested' };
        if (current.state !== 'present') return unavailable;
        return { ...summary, state: 'counts-agree', check: 'Confirm release identity and publication date with the owner' };
    });
}
