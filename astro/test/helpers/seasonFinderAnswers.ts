// Real answers of sdv-db's POST /v1/graphql to the season finders' own requests (fixtures/season-finder.json), replayed by
// request: a test whose finder sends any other document or variables fails with "no recorded answer".
// To record again after a change to features/seasonFinder/data.ts, run a sdv-db API and
//   SEASON_FINDER_API=http://127.0.0.1:8099 SEASON_FINDER_KEY=<its key> npx vitest run seasonFinder
// (the network guard allows localhost only), then read the diff.
import { readFileSync, writeFileSync } from 'node:fs';
import type { GraphQLOptions, GraphQLResult } from '../../src/resources/sdv/transport';

interface Answer { document: string; variables: Record<string, unknown>; body: { data: Record<string, unknown> } }
const FILE = new URL('../fixtures/season-finder.json', import.meta.url);
const API = process.env.SEASON_FINDER_API;
const recorded: { _source: string; documents: Record<string, string>; answers: Answer[] } = JSON.parse(readFileSync(FILE).toString());
if (API) { recorded.answers = []; recorded.documents = {}; }

/** Every request of the current test, in order. */
export const requests: { document: string; variables: any; tables: [string, string][]; cacheTTL: number }[] = [];
/** Set to make the next requests fail, or answer with an earlier (stale) answer. */
export const api = { down: false, stale: false };

export async function answer<T>(document: string, variables: Record<string, unknown>, options: GraphQLOptions<T>): Promise<GraphQLResult<T>> {
    requests.push({ document, variables: structuredClone(variables), tables: options.tables, cacheTTL: options.cacheTTL });
    if (api.down) throw new Error('SDV API request to graphql failed: HTTP 503');
    const name = /^query (\w+)/.exec(document)![1];
    const same = (a: Answer) => a.document === name && JSON.stringify(a.variables) === JSON.stringify(variables);
    let found = recorded.answers.find(same);
    if (!found && API) {
        const res = await fetch(`${API}/v1/graphql`, {
            method: 'POST', headers: { Authorization: `Bearer ${process.env.SEASON_FINDER_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: document, variables }),
        });
        const body = await res.json() as Answer['body'] & { errors?: unknown };
        if (!res.ok || body.errors) throw new Error(`HTTP ${res.status} ${JSON.stringify(body.errors)}`);
        found = { document: name, variables: structuredClone(variables), body };
        recorded.documents[name] = document;
        recorded.answers.push(found);
        const { _source, documents, answers } = recorded;
        writeFileSync(FILE, `{"_source": ${JSON.stringify(_source)},\n"documents": ${JSON.stringify(documents)},\n"answers": [\n${answers.map((a) => JSON.stringify(a)).join(',\n')}\n]}\n`);
    }
    if (!found || recorded.documents[name] !== document) throw new Error(`no recorded answer for ${name} ${JSON.stringify(variables)}`);
    return { data: options.decode(found.body.data, `graphql#${name}`), stale: api.stale };
}
