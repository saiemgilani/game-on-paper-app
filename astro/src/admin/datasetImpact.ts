import { FLAG_EVIDENCE } from '../utils/flagEvidence';
import { STORY_TABLES } from '../utils/gameStory';
import catalog from './datasetSources.json';

type Kind = 'table' | 'release' | 'source';
type Feature = { name: string; leagues: string[]; routes: string[]; build?: string; visibility?: 'Public' | 'Preview' };
interface Row { kind: Kind; id: string; features: Feature[]; via: string[] }
const sources = new Map<string, string[]>(Object.entries(catalog));
const kinds = new Set(['table', 'release', 'source']);
const leagues = new Set(['nba', 'wnba', 'mbb', 'wbb', 'cfb', 'nfl', 'site']);
const pageSize = 20;
const schemaLeagues = new Map([['nba_stats', 'nba'], ['wnba_stats', 'wnba'], ['ncaa_mfb', 'cfb']]);

// A flag may read the same table with several filters. Count each consumer once.
// Preserve the flag's full scope. A shared feature can consume another league's data.
function reverseIndex() {
    const rows = new Map<string, Row>();
    for (const [name, definition] of Object.entries(FLAG_EVIDENCE)) {
        const feature = { name, leagues: definition.leagues, routes: definition.routes };
        function add(kind: Kind, id: string) {
            const key = kind + ':' + id;
            let row = rows.get(key);
            if (!row) {
                row = { kind, id, features: [], via: kind === 'table' ? sources.get(id) ?? [] : [] };
                rows.set(key, row);
            }
            if (!row.features.includes(feature)) row.features.push(feature);
        }
        for (const read of definition.reads) {
            const id = read.split('?')[0];
            if (id !== 'unknown') add('table', id);
        }
        for (const tag of definition.releases ?? []) add('release', tag);
        for (const label of definition.sources ?? []) add('source', label);
    }
    // GamePage and routes/basketball/game read the nightly game_story
    // tables. Their processor fallback is a separate path with unknown freshness.
    for (const league of ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb']) {
        const prefix = league === 'cfb' ? '' : '/' + league;
        const feature: Feature = {
            name: 'Final game story', leagues: [league], routes: [prefix + '/game/{id}'],
            build: league + ' game_story', visibility: league === 'cfb' || league === 'nfl' ? 'Public' : 'Preview',
        };
        for (const table of Object.values(STORY_TABLES)) {
            const id = league + '/' + table;
            const key = 'table:' + id;
            const row = rows.get(key) ?? { kind: 'table', id, features: [] as Feature[], via: sources.get(id) ?? [] };
            row.features.push(feature);
            rows.set(key, row);
        }
    }
    return [...rows.values()].sort((a, b) => b.features.length - a.features.length || a.id.localeCompare(b.id));
}
const inputs = reverseIndex();

export function impact(params: URLSearchParams) {
    const q = (params.get('q') ?? '').trim().slice(0, 80);
    const needle = q.toLowerCase();
    const tableQuery = needle.split('?')[0].replace(/^\/?v1\//, '').replace(/^(cfb|nfl|nba|wnba|mbb|wbb|nba_stats|wnba_stats|ncaa_mfb)\./, '$1/');
    const requested = params.get('league') ?? '';
    const league = leagues.has(requested) ? requested : '';
    const type = params.get('type') ?? '';
    const kind = kinds.has(type) ? type : '';
    const results: Row[] = [];
    for (const row of inputs) {
        const release = row.via.some(s => s.includes('/releases/tag/'));
        if (kind && row.kind !== kind && !(kind === 'release' && release)) continue;
        const schema = row.id.split('/')[0];
        const origin = schemaLeagues.get(schema) ?? schema;
        const bySchema = row.kind === 'table' && league !== 'site' && leagues.has(origin);
        if (league && bySchema && league !== origin) continue;
        const matches = (row.kind === 'table' && !!tableQuery && row.id.toLowerCase().includes(tableQuery))
            || [row.id, ...row.via].some(s => s.toLowerCase().includes(needle));
        const features = row.features.filter(f => (!league || bySchema || f.leagues.some(l => l === league))
            && (matches || f.name.toLowerCase().includes(needle) || f.build?.includes(needle)
                || f.routes.some(route => route.toLowerCase().includes(needle))));
        if (features.length) results.push({ ...row, features });
    }
    const total = results.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1));
    return { rows: results.slice((page - 1) * pageSize, page * pageSize), total, page, pages, q, league, kind };
}
