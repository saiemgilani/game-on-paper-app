// Use the league's rendered directory as the allow-list. Never construct a
// destination from a query or duplicate feature and subscription predicates.
const aliases: Record<string, string> = {
    '/': 'schedule scores live games',
    '/scoreboard': 'schedule scores live games',
    '/leaders/teams': 'team stats team leaderboard team rankings epa havoc',
    '/teams/differential': 'team stats net statistics',
    '/players/passing': 'quarterbacks qb stats passers',
    '/players/rushing': 'running backs rushers',
    '/players/receiving': 'receivers targets',
    '/players/compare': 'compare players head to head',
    '/game/matchup': 'matchup compare teams head to head',
    '/charts/builder': 'chart builder scatter plot graph',
    '/games/find': 'game search game finder box scores',
    '/search/seasons': 'season search player stats',
    '/search/team-seasons': 'team season search team stats',
    '/leaders': 'player stats player leaders leaderboard recent form',
    '/scatter': 'scatter plot chart builder graph',
    '/glossary': 'definitions metrics terms',
    '/portal': 'transfer portal transfers',
    '#game-pins': 'pin games game pins saved games favorites',
    '#my-teams': 'saved teams favorite teams',
};

const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export type ToolHit = { type: 'tool'; id: string; href: string; label: string; sublabel: string };

export function toolSearch(doc: Document, phrase: string): ToolHit[] {
    const query = normalize(phrase);
    const root = doc.querySelector<HTMLElement>('.task-ready #task-navigation');
    if (!root || query.length < 3) return [];

    const found = new Map<string, ToolHit>();
    for (const link of root.querySelectorAll<HTMLAnchorElement>('#task-sections a[href]')) {
        const href = link.getAttribute('href')!;
        if (!/^\/[^/\\]/.test(href) && href !== '/') continue;
        if (link.origin !== doc.location.origin) continue;
        const path = link.pathname.replace(/^\/(nfl|nba|wnba|mbb|wbb)(?=\/|$)/, '') || '/';
        if (/^\/(admin|account|pro|plus|preview)(\/|$)/.test(path)) continue;
        const label = link.textContent?.trim();
        if (!label || found.has(href)) continue;
        const words = normalize(label);
        const extra = aliases[link.hash || path.replace(/^\/year\/\d{4}\//, '/')] ?? '';
        if (![words, extra].some(text => (' ' + text).includes(' ' + query))) continue;
        const task = link.closest<HTMLElement>('[data-task]')!.dataset.task;
        found.set(href, { type: 'tool', id: href, href, label, sublabel: root.dataset.league + ' · ' + task });
    }
    // A named tool wins over an alias, then retain directory order.
    const priority = (hit: ToolHit) => normalize(hit.label).startsWith(query) ? 0 : 1;
    return [...found.values()].sort((a, b) => priority(a) - priority(b)).slice(0, 3);
}
