// Private, read-only cross-check. No source URL is ever requested. Only
// aggregate counts leave the process, even on invalid or contradictory input.
const id = value => typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value);
const gameDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

// Some school books supply a line score. Verify the transcription before
// comparing the final. Overtime periods must be present for both teams.
function validPeriods(league, teams) {
    if (!teams.some(t => Object.hasOwn(t, 'periods'))) return true;
    const regulation = league === 'mbb' ? 2 : 4;
    const [a, b] = teams.map(t => t.periods);
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length < regulation) return false;
    let margin = 0;
    for (let i = 0; i < a.length; i++) {
        if (i >= regulation && margin !== 0) return false;
        if (![a[i], b[i]].every(n => Number.isSafeInteger(n) && n >= 0)) return false;
        margin += a[i] - b[i];
    }
    return teams.every(t => t.periods.reduce((sum, n) => sum + n, 0) === t.score);
}

// A fragment or a different case for the host does not make a second
// source. Non-URL references remain valid for privately held documents.
function reference(source, groupMirrors = false) {
    try {
        const url = new URL(source);
        url.hash = '';
        // A school may redirect the same recap through its older HTTP,
        // www or trailing-slash URL. Treat those as one citation while
        // preserving article identifiers in paths and query parameters.
        if (groupMirrors && (url.protocol === 'https:' || url.protocol === 'http:')) {
            if (url.searchParams.get('print') === '1') url.searchParams.delete('print');
            url.protocol = 'https:';
            url.hostname = url.hostname.replace(/^www\./, '').replace(/\.$/, '');
            // Decode only unreserved characters. Encoded slashes and
            // other delimiters can be part of a distinct article identifier.
            url.pathname = url.pathname.replace(/%[\da-f]{2}/gi, escape => {
                const char = String.fromCharCode(parseInt(escape.slice(1), 16));
                return /[a-z\d._~-]/i.test(char) ? char : escape.toUpperCase();
            }).replace(/\/+$/, '');
            // The school and sport scope the box score ID. Season and
            // opponent slugs may change without creating another source.
            const box = /^(\/sports\/(?:mens|womens)-basketball\/stats)(?:\/[\d-]+(?:\/[\w.~-]+)?)?(\/boxscore\/\d+)$/.exec(url.pathname);
            if (box) {
                // The ID is decimal. Preserve precision and collapse zero-padded spellings.
                url.pathname = box[1] + box[2].replace(/\/0+(?=\d)/, '/');
                // This numeric ID identifies the complete game. Alternate
                // views of it are not independent school publications.
                url.search = '';
            }
        }
        // Analytics tags and query order cannot turn one gamebook into two.
        for (const key of [...url.searchParams.keys()]) {
            if (/^(?:utm_.*|gclid|fbclid)$/i.test(key)) url.searchParams.delete(key);
        }
        url.searchParams.sort();
        return url.href;
    } catch {
        return source.trim();
    }
}

// A second page on the same school site is another match, not
// independent evidence. Keep offline references for manual review.
function publisher(source) {
    try {
        const url = new URL(source);
        if (!url.username && !url.password && !/^[\d.]+$/.test(url.hostname)
            && (url.protocol === 'https:' || url.protocol === 'http:')) {
            // Treat sibling sites (stats and athletics, for example)
            // conservatively. The operator still checks syndication.
            const labels = url.hostname.replace(/\.$/, '').split('.');
            return labels.length > 1 ? labels.slice(-2).join('.') : null;
        }
    } catch { /* offline citation */ }
    return null;
}

// Two domains can carry the same wire story or syndicated statistics.
// A reviewer must identify the original school publishers and an opposing
// school's own reporting. The URLs remain offline and never leave the index.
function independent(row) {
    const other = row.confirmation;
    if (!other || !row.gameDate || row.gameDate !== other.gameDate || row.publisherTeamId === other.publisherTeamId
        || ![row, other].every(book => row.teams.some(team => team.id === book.publisherTeamId))
        || row.kind !== 'school-box' || other.kind !== 'school-recap') return false;
    const sources = [row, other].map(book => publisher(book.source));
    return sources.every(Boolean) && sources[0] !== sources[1]
        && [row, other].every((book, i) => typeof book.originalSource === 'string'
            && publisher(book.originalSource) === sources[i]);
}

function confirmationAgrees(row) {
    const other = row.confirmation;
    if (typeof other?.source !== 'string' || !other.source.trim() || reference(other.source) === reference(row.source)
        || (Object.hasOwn(other, 'gameDate') && (!gameDate(other.gameDate) || (row.gameDate && other.gameDate !== row.gameDate)))
        || ['league', 'gameId', 'winnerId'].some(k => Object.hasOwn(other, k) && other[k] !== row[k])
        || !Array.isArray(other.teams) || other.teams.length !== 2) return false;
    // Compare by team even if one book lists the home team first.
    for (const team of row.teams) {
        const match = other.teams.find(c => c?.id === team.id);
        if (!match || match.score !== team.score) return false;
        if (team.periods && Array.isArray(match.periods)
            && (match.periods.length !== team.periods.length || match.periods.some((n, i) => n !== team.periods[i]))) return false;
    }
    return validPeriods(row.league, other.teams);
}

export function gamebookIndex(rows, leagues) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw new Error('Invalid gamebook list');
    const books = new Map();
    const claims = new Map();
    function claim(key, entry) {
        const previous = claims.get(key);
        if (previous && previous !== entry) previous.confirmed = entry.confirmed = false;
        claims.set(key, entry);
    }
    for (const row of rows) {
        const { league, gameId, teams, source, winnerId } = row ?? {};
        if (!leagues.has(league) || !id(gameId) || typeof source !== 'string' || !source.trim()
            || (Object.hasOwn(row, 'gameDate') && !gameDate(row.gameDate))
            || !Array.isArray(teams) || teams.length !== 2 || !teams.every(t => id(t?.id)
                && Number.isSafeInteger(t.score) && t.score >= 0)) throw new Error('Invalid gamebook entry');
        const [a, b] = teams;
        const key = league + '/' + gameId;
        if (!validPeriods(league, teams) || a.id === b.id || a.score === b.score || winnerId !== (a.score > b.score ? a.id : b.id)
            || books.has(key)) throw new Error('Ambiguous gamebook entry');
        // An optional opposing school result is corroboration only. Never
        // use it to replace an incomplete book or identify a private game.
        if (Object.hasOwn(row, 'confirmation') && !confirmationAgrees(row))
            throw new Error('Conflicting gamebook confirmation');
        const entry = { teams, gameDate: row.gameDate ?? row.confirmation?.gameDate, confirmed: independent(row) };
        books.set(key, entry);
        // Distinct links can still describe the same game under two IDs.
        // Hold a same-day rematch for review even if the team order flips.
        if (entry.gameDate) claim([league, entry.gameDate, ...[a.id, b.id].sort()].join('/'), entry);
        // A copied citation can agree with multiple transcriptions. Require
        // manual review of every affected game, regardless of input order.
        for (const book of [row, row.confirmation]) {
            for (const url of [book?.source, book?.originalSource]) {
                if (typeof url !== 'string' || !publisher(url)) continue;
                claim(reference(url, true), entry);
            }
        }
    }
    return books;
}

export function gamebookReview(books, league, gameId, competitors, easternDay) {
    const book = books.get(league + '/' + gameId);
    if (!book) return 'missing';
    // Rematches can have the same score. Match the Eastern game day,
    // not a story's publication date or the UTC date of a late tip.
    if (book.gameDate && book.gameDate !== easternDay) return 'conflicting';
    // reviewFinal already verified a public final. A home/away designation
    // change must not transfer either team's points to the other.
    return book.teams.every(t => competitors.some(c => t.id === c.team.id && t.score === Number(c.score)))
        ? 'agreed' : 'conflicting';
}
