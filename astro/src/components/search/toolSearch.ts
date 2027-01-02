// Shared with the header's directory filter, which runs without the search bundle.
export const positionKeywords = {
    '/players/passing': 'quarterbacks quarterback qb qbs stats passers signal callers completions attempts',
    '/players/rushing': 'running backs running back rb rbs stats rushers halfbacks tailbacks fullbacks hb hbs fb carries',
    '/players/receiving': 'wide receivers receiver wr wrs stats targets wideouts tight ends tight end te tes catches receptions',
};

// Use the league's rendered directory as the allow-list. Never construct a
// destination from a query or duplicate feature and subscription predicates.
const aliases: Record<string, string> = {
    '/': 'schedule scores live games',
    '/scoreboard': 'schedule scores live games',
    '/leaders/teams': 'team stats team leaderboard team rankings epa havoc',
    '/coaches/fourth-downs': '4th downs fourth down decisions conversion attempts',
    '/leaders/special-teams': 'special teams kickers kicking field goals punters punting',
    '/coaches/pace': 'play calling coaching tendencies',
    '/teams/offensive': 'offense stats offensive epa rushing epa passing epa',
    '/teams/defensive': 'defense stats defensive epa epa allowed',
    '/teams/differential': 'team stats net statistics',
    ...positionKeywords,
    '/players/compare': 'compare players head to head',
    '/game/matchup': 'matchup compare teams head to head',
    '/charts/builder': 'chart builder scatter plot graph',
    '/games/find': 'game search game finder box scores',
    '/search/seasons': 'season search player stats',
    '/search/team-seasons': 'team season search team stats',
    '/leaders': 'player stats player leaders leaderboard recent form',
    '/lineups/find': 'find lineups lineup search combinations',
    '/lineups/build': 'build lineup create lineup',
    '/leaderboards?board=lineups': 'lineup rankings lineup leaders',
    '/leaderboards?board=impact': 'player impact adjusted plus minus',
    '/leaderboards?board=value': 'war player value',
    '/leaderboards?board=poe': 'poe points over expected',
    '/shots': 'shooting maps shot locations',
    '/teams/compare': 'team comparison head to head',
    '/scatter': 'scatter plot chart builder graph',
    '/glossary': 'definitions metrics terms',
    '/portal': 'transfer portal transfers',
    '#game-pins': 'pin games game pins saved games favorites',
    '#my-teams': 'saved teams favorite teams',
};

const basketballTerms: Record<string, string> = {
    '/players': 'find player player directory roster',
    '/teams': 'team directory find team',
    '/players/table': 'player stats points assists rebounds blocks steals threes three pointers',
    '/players/ranks': 'player stats ranks rankings points assists rebounds',
    '/shots': 'shot chart shooting maps shot locations three pointers threes',
    '/leaders': 'player stats points assists rebounds leaders leaderboard recent form',
    'impact': 'player stats player ratings plus minus rapm adjusted plus minus',
    'teams:ratings': 'team stats team rankings team ratings efficiency offense defense',
    'teams:factors': 'four factors team factors shooting turnovers rebounds free throws',
    'teams:strength': 'strength of schedule sos',
    'teams:flow': 'game flow team pace',
};

// Both search surfaces use only links already granted to this viewer.
export function basketballKeywords(path: string): string | undefined {
    const [route, query] = path.split('?');
    if (route !== '/leaderboards') return basketballTerms[route];
    const params = new URLSearchParams(query);
    const board = params.get('board');
    const key = board === 'teams' ? 'teams:' + params.get('group') : board ?? '';
    return Object.hasOwn(basketballTerms, key) ? basketballTerms[key] : undefined;
}

const positionCode = /^(fb|(?:qb|rb|wr|hb|te)s?)$/;
const normalize = (text: string) => text.toLowerCase().replace(/\+\s*\/\s*-/g, ' plus minus ')
    .replace(/\b(q\.b|r\.b|w\.r|t\.e|h\.b|f\.b)\b/g, code => code.replace('.', ''))
    .replace(/[^a-z0-9]+/g, ' ').trim();

export type ToolHit = { type: 'tool'; id: string; href: string; label: string; sublabel: string };

/** The regrouped menu's link to every page of the league ('site-menu'), when this viewer has that menu. */
export const allPagesLink = (doc: Document) =>
    doc.querySelector<HTMLAnchorElement>('header [data-flag="site-menu"] a[href*="/pages"]');

/** `pages`: the league's All pages list (components/SiteMenuPages.astro), read once by SiteSearch.svelte. It holds
 *  what this viewer may open, so it takes the task directory's place. */
export function toolSearch(doc: Document, phrase: string, pages?: { doc: Document; league: string }): ToolHit[] {
    const root = pages ? pages.doc.querySelector<HTMLElement>('#all-pages') : doc.querySelector<HTMLElement>('.task-ready #task-navigation');
    const league = (pages?.league ?? root?.dataset.league)?.toLowerCase();
    if (!root || !league) return [];
    // A league name can narrow this directory, never switch leagues or invent routes.
    const term = normalize(phrase);
    const parts = term.split(' ');
    if (parts.some(word => /^(cfb|nfl|nba|wnba|mbb|wbb)$/.test(word) && word !== league)) return [];
    const termsOnly = parts.filter(word => word !== league);
    const query = termsOnly.join(' ');
    // The site search accepts two letters. Keep this exception to exact
    // position abbreviations, never arbitrary two-letter prefixes.
    const position = positionCode.test(query);
    // The page list also takes a whole two-letter word of a name (TV).
    const short = query.length < 3 && !position;
    if (query.length < 2 || (short && !pages)) return [];
    const tokens = [...new Set(termsOnly)];
    const codes = tokens.filter(token => positionCode.test(token));
    const last = termsOnly.at(-1);

    const found = new Map<string, ToolHit>();
    const phrases = new Set<string>();
    for (const link of root.querySelectorAll<HTMLAnchorElement>(pages ? 'section li a[href]' : '#task-sections a[href]')) {
        const href = link.getAttribute('href')!;
        if (!/^\/[^/\\]/.test(href) && href !== '/') continue;
        if (link.origin !== doc.location.origin) continue;
        const route = /^\/(nfl|nba|wnba|mbb|wbb)(?=\/|$)/.exec(link.pathname);
        if ((!pages || route) && (route?.[1] ?? 'cfb') !== league) continue; // the page list may link a page the leagues share
        const path = link.pathname.slice(route?.[0].length ?? 0) || '/';
        if (/^\/(admin|account|pro|plus|preview)(\/|$)/.test(path)) continue;
        const label = link.textContent?.trim();
        if (!label || found.has(href)) continue;
        const words = normalize(label);
        if (short && !words.split(' ').includes(query)) continue;
        // Individual basketball boards share a route and differ only by query.
        const key = path === '/leaderboards' ? path + '?board=' + new URLSearchParams(link.search).get('board')
            : path.replace(/^\/year\/\d{4}\//, '/');
        const hoops = /^(nba|wnba|mbb|wbb)$/.test(league);
        const extra = hoops && !link.hash ? basketballKeywords(path + link.search) ?? aliases[key] ?? '' : aliases[link.hash || key] ?? '';
        // People also type “EPA rushing” or “stats quarterbacks”. Allow
        // reordered whole words, but keep exact phrases ahead of them.
        // "stats te" must not match the start of "stats team".
        if (codes.some(code => !extra.split(' ').includes(code))) continue;
        const direct = position || [words, extra].some(text => (' ' + text).includes(' ' + query));
        if (!direct) {
            if (tokens.length < 2) continue;
            const terms = (words + ' ' + extra).split(' ');
            // While typing a reordered query, only its final word can be
            // partial. Keep short abbreviations and earlier words exact.
            if (!tokens.every(token => terms.includes(token) ||
                (token === last && token.length >= 3 && terms.some(term => term.startsWith(token))))) continue;
        }
        if (direct) phrases.add(href);
        const task = pages ? link.closest('section')!.querySelector('h2')?.textContent?.trim() : link.closest<HTMLElement>('[data-task]')!.dataset.task;
        found.set(href, { type: 'tool', id: href, href, label, sublabel: league.toUpperCase() + ' · ' + task });
    }
    // A named tool wins over an alias, then retain directory order.
    // ("Travel: Stadiums" is named Stadiums as well)
    const priority = (hit: ToolHit) => hit.label.split(': ').some(name => normalize(name).startsWith(query)) ? 0 : phrases.has(hit.href) ? 1 : 2;
    return [...found.values()].sort((a, b) => priority(a) - priority(b)).slice(0, pages ? 5 : 3);
}
