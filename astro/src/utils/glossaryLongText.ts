/** The long text of a glossary term's page ('glossary-term-pages', ACC-2026-0120): static/glossary-terms/<slug>.md, and the
 * league benchmark table above it (static/glossary-benchmarks.json, scripts/update_glossary_benchmarks.py). A term without
 * a file has neither. */
import type { AstroInstance } from 'astro';
import benchmarks from '../static/glossary-benchmarks.json';
import { METRIC_YEAR } from './constants';
import type { TermLink } from './glossaryTerms';
import { leaguePath } from './league';
import type { FootballLeague } from './teamLeaders';

export interface TermFrontMatter {
    slug: string;
    /** the Related Terms list, in this order (instead of the term's families) */
    related: string[];
    /** keys of TERM_ROUTES: pages beside the leaderboards that show the number */
    usedIn: (keyof typeof TERM_ROUTES)[];
    /** the ESPN id of the game the text works through; the text links it */
    exampleGameId: string;
}
interface TermFile { frontmatter: TermFrontMatter; rawContent(): string; compiledContent(): Promise<string> }

/** The public pages, on both leagues' sites, that a term's `usedIn` may name. */
export const TERM_ROUTES = {
    '/charts/trends': 'National Trends',
    '/charts/builder': 'Chart Builder',
    '/year/{season}/teams/differential': '{season} Teams: Net',
    '/year/{season}/teams/offensive': '{season} Teams: Offense',
    '/year/{season}/teams/defensive': '{season} Teams: Defense',
    '/year/{season}/teams/fourth-downs': '{season} Teams: Fourth Downs',
} as const;

const files = import.meta.glob<TermFile & AstroInstance>('../static/glossary-terms/*.md', { eager: true });
/** file name (without .md) -> file */
export const TERM_FILES: ReadonlyMap<string, TermFile> = new Map(Object.entries(files).map(([path, file]) => [path.replace(/^.*\/|\.md$/g, ''), file]));

const withSeason = (text: string) => text.replace('{season}', String(METRIC_YEAR));
export const usedInLinks = (file: TermFile | undefined, league: FootballLeague): TermLink[] =>
    (file?.frontmatter.usedIn ?? []).map((route) => ({ title: withSeason(TERM_ROUTES[route]), path: leaguePath(league, withSeason(route)) }));

/** The text as HTML: the site's small headings and tables, and every link into the site through `link` (the reader's league, preview and admin view). */
export async function longTextHtml(file: TermFile, link: (path: string) => string): Promise<string> {
    const html = await file.compiledContent();
    return html.replace(/<h2 /g, '<h2 class="fs-5" ').replace(/<table>/g, '<table class="table table-sm w-auto">')
        .replace(/href="(\/[^"]*)"/g, (_, path: string) => `href="${link(path).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`);
}

type Metric = keyof typeof benchmarks.leagues.cfb.metrics;
type Row = [label: string, metric: Metric];
const sides = (stat: string): Row[] => [['Offense', `${stat}_off` as Metric], ['Defense', `${stat}_def` as Metric]];
const fixed = (digits: number) => (v: number) => v.toFixed(digits).replace(/^-(0(\.0+)?)$/, '$1');
const percent = (v: number) => `${(v * 100).toFixed(1)}%`;

/** Which numbers a term's table shows. A term that is not a rate of a team season has none. */
const TERM_BENCHMARKS: Record<string, { unit: string; rows: Row[]; format: (v: number) => string }> = {
    'expected-points-added-epa': { unit: 'EPA per game', rows: sides('EPAgame'), format: fixed(1) },
    'epa-per-play-epa-play': { unit: 'EPA/play', rows: sides('EPAplay'), format: fixed(2) },
    'net-epa-per-play': { unit: 'Net EPA/play', rows: [['Net', 'EPAplay_margin'], ['Net, adjusted', 'net_adj_epa']], format: fixed(2) },
    'adjusted-epa-play': { unit: 'Adjusted EPA/play', rows: [['Offense', 'adj_off_epa'], ['Defense', 'adj_def_epa'], ['Net', 'net_adj_epa']], format: fixed(2) },
    'successful-play-success-rate': { unit: 'Success Rate', rows: sides('success'), format: percent },
    'explosive-play-explosiveness': { unit: 'Explosive Play Rate', rows: sides('explosive'), format: percent },
    'havoc-rate': { unit: 'Havoc Rate', rows: [['Defense', 'havoc_def'], ['Offense (allowed)', 'havoc_off']], format: percent },
};

export interface BenchmarkTable {
    unit: string;
    season: number;
    leagues: { name: string; teams: number; rows: { label: string; cuts: string[] }[] }[];
}

/** A term's table: each league's 10th, 50th and 90th percentile team season, bad to good. Null for a term with no rows. */
export function termBenchmarks(slug: string): BenchmarkTable | null {
    const term = TERM_BENCHMARKS[slug];
    if (!term) return null;
    const { cfb, nfl } = benchmarks.leagues;
    const league = (name: string, from: { teams: number; metrics: Record<Metric, number[]> }) =>
        ({ name, teams: from.teams, rows: term.rows.map(([label, metric]) => ({ label, cuts: from.metrics[metric].map(term.format) })) });
    return { unit: term.unit, season: benchmarks.season, leagues: [league('College (FBS)', cfb), league('NFL', nfl)] };
}
