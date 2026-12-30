// Stands in for sdv-db's POST /v1/graphql in Play Finder's tests: real plays from the published play-by-play files
// (fixtures/play-finder.json, see fixtures/README.md), put back in the shape the API answers with. A read for any other
// team or season fails with "no recorded answer".
import { readFileSync } from 'node:fs';
import type { GraphQLOptions, GraphQLResult } from '../../src/resources/sdv/transport';

type Row = (string | number | boolean | null)[];
interface Recorded { season: number; team: string; games: (Record<string, unknown> & { plays: Row[] })[] }
const file: { playFields: string[]; answers: Record<string, Recorded> } = JSON.parse(readFileSync(new URL('../fixtures/play-finder.json', import.meta.url)).toString());

/** Every request of the current test, in order. */
export const requests: { document: string; variables: any; tables: [string, string][]; cacheTTL: number; timeoutMs?: number }[] = [];
/** down: the API fails. stale: it answers with an earlier answer. cut: more plays than the query's limit. */
export const api = { down: false, stale: false, cut: false };
export const reset = () => { requests.length = 0; Object.assign(api, { down: false, stale: false, cut: false }); };

export function body(league: string): Record<string, unknown> {
    const { games } = file.answers[league];
    return {
        games: {
            pageInfo: { hasNextPage: false },
            nodes: games.map(({ plays, ...game }) => ({
                ...game,
                plays: { pageInfo: { hasNextPage: api.cut }, nodes: plays.map((row) => Object.fromEntries(file.playFields.map((key, i) => [key, row[i]]))) },
            })),
        },
    };
}

export async function answer<T>(document: string, variables: Record<string, unknown>, options: GraphQLOptions<T>): Promise<GraphQLResult<T>> {
    requests.push({ document, variables: structuredClone(variables), tables: options.tables, cacheTTL: options.cacheTTL, timeoutMs: options.timeoutMs });
    if (api.down) throw new Error('SDV API request to graphql failed: HTTP 503');
    const recorded = file.answers[String(variables.league)];
    if (recorded?.season !== variables.season || recorded.team !== variables.team) throw new Error(`no recorded answer for ${JSON.stringify(variables)}`);
    return { data: options.decode(body(String(variables.league)), 'graphql#PlayFinder'), stale: api.stale };
}
