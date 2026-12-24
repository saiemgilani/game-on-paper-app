// Which Claude model reads season finder questions (ACC-2026-0457): every hand-answered question in test/fixtures/season-ask-questions.tsv,
// once per model, through the site's own prompt and checks (read.ts), graded against the answer written by hand. It SPENDS MONEY and
// stops at EVAL_MAX_USD.
//   ANTHROPIC_API_KEY=… EVAL_MAX_USD=28 npx vitest run --config vitest.eval.config.ts
// EVAL_QUESTIONS (default all) and EVAL_MODELS (default all three, comma-separated) narrow it. One JSON line per answer goes to
// eval/out/season-reads.jsonl (git-ignored), so a stopped run goes on where it was; a failed call is not kept, and is asked again.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { askSeasonFinder } from '../src/features/seasonFinder/ask';
import { parseSeasonFinder, seasonFinderSearch, type FinderKind, type FinderLeague } from '../src/features/seasonFinder/filters';
import { READ_SCHEMA, READ_SYSTEM, readFilter, readInput } from '../src/features/seasonFinder/read';
import { finderSetup } from '../src/features/seasonFinder/route';
import { askClaude, CLAUDE_MODELS, type ClaudeModel } from '../src/resources/claude';

vi.mock('cloudflare:workers', () => {
    const store = new Map<string, string>();
    const kv = { get: async (k: string, t?: string) => { const v = store.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } };
    return { env: { SDV_API_CACHE: kv, GOP_ADMIN: kv }, waitUntil: () => {}, WorkerEntrypoint: class {}, DurableObject: class {} };
});
vi.mock('astro:env/server', async (orig) => ({ ...(await orig<object>().catch(() => ({}))), getSecret: (n: string) => process.env[n] }));

const OUT = new URL('./out/season-reads.jsonl', import.meta.url);
const MAX = Number(process.env.EVAL_MAX_USD ?? 0);
const MODELS = (process.env.EVAL_MODELS?.split(',') ?? Object.keys(CLAUDE_MODELS)) as ClaudeModel[];
interface Line { model: ClaudeModel; set: string; rules: string; page: string; question: string; want: string; got: string; unused: string[]; right: boolean; usd: number; ms: number; raw: unknown }

const link = (kind: FinderKind, league: FinderLeague, query: string) => { const { options } = finderSetup(kind, league); return `${kind}/${league} ${seasonFinderSearch(parseSeasonFinder(new URLSearchParams(query), options), options)}`; };
const all = readFileSync(new URL('../test/fixtures/season-ask-questions.tsv', import.meta.url), 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => {
    const [set, rules, page, question, answer, query = ''] = l.split('\t');
    const [kind, league] = page.split('/') as [FinderKind, FinderLeague];
    return { set, rules, page, kind, league, question, want: answer === 'none' ? 'none' : link(...answer.split('/') as [FinderKind, FinderLeague], query) };
});
const COUNT = Math.min(Number(process.env.EVAL_QUESTIONS ?? all.length), all.length);
// spread over the file, so every set and both leagues are in a short run
const questions = Array.from({ length: COUNT }, (_, i) => all[Math.floor(i * all.length / COUNT)]);
const lines = () => (existsSync(OUT) ? readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) : []);

test('reading the questions, per model', async () => {
    expect(MAX, 'EVAL_MAX_USD: the most this may spend').toBeGreaterThan(0);
    expect(process.env.ANTHROPIC_API_KEY, 'ANTHROPIC_API_KEY').toBeTruthy();
    mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
    const done = new Set(lines().map((l) => `${l.model}\n${l.page}\n${l.question}`));
    let usd = lines().reduce((n, l) => n + l.usd, 0);
    const failed: Record<string, number> = {};
    const ask = async (model: ClaudeModel, q: (typeof all)[number]) => {
        const at = performance.now();
        const said = await askClaude({ model, system: READ_SYSTEM, user: readInput(q.question, q, finderSetup(q.kind, q.league).current), schema: READ_SCHEMA });
        usd += said.usd;
        if (!said.ok) { const k = `${model} ${said.reason} ${said.detail ?? ''}`; failed[k] = (failed[k] ?? 0) + 1; return; }
        const read = readFilter(said.json, q.question, finderSetup);
        const got = read ? `${read.kind}/${read.league} ${read.link}` : 'none';
        const line: Line = { model, set: q.set, rules: q.rules, page: q.page, question: q.question, want: q.want, got, unused: read?.unused ?? [], right: got === q.want, usd: said.usd, ms: Math.round(performance.now() - at), raw: said.json };
        appendFileSync(OUT, `${JSON.stringify(line)}\n`);
    };
    // a few at a time per model; the first alone, so the rest find its prompt in the cache
    await Promise.all(MODELS.map(async (model) => {
        const todo = questions.filter((q) => !done.has(`${model}\n${q.page}\n${q.question}`));
        if (todo.length && usd < MAX) await ask(model, todo.shift()!);
        await Promise.all([0, 1, 2, 3].map(async () => { while (todo.length && usd < MAX && Object.values(failed).reduce((a, b) => a + b, 0) < 40) await ask(model, todo.shift()!); }));
    }));
    const kept = lines(), asked = new Set(questions.map((q) => `${q.page}\n${q.question}`));
    const summary = MODELS.map((model) => {
        const l = kept.filter((x) => x.model === model && asked.has(`${x.page}\n${x.question}`)), ms = l.map((x) => x.ms).sort((a, b) => a - b);
        const cost = l.reduce((n, x) => n + x.usd, 0);
        return {
            model, asked: l.length, right: l.filter((x) => x.right).length,
            // a search where the question has none, or none where it has one
            searched_wrongly: l.filter((x) => x.want === 'none' && x.got !== 'none').length, gave_up_wrongly: l.filter((x) => x.want !== 'none' && x.got === 'none').length,
            // the wrong search with nothing said about it: the kind a reader could miss
            wrong_and_silent: l.filter((x) => !x.right && x.got !== 'none' && !x.unused.length).length,
            right_where_rules_fell_short: `${l.filter((x) => x.rules === 'no' && x.right).length}/${l.filter((x) => x.rules === 'no').length}`,
            usd: Number(cost.toFixed(4)), usd_each: Number((cost / Math.max(1, l.length)).toFixed(5)), ms_median: ms[ms.length >> 1], ms_p95: ms[Math.floor(ms.length * 0.95)],
        };
    });
    const rules = questions.filter((q) => { const r = askSeasonFinder(q.question, q, finderSetup); return (r.understood ? link(r.kind, r.league, seasonFinderSearch(r.filter, finderSetup(r.kind, r.league).options)) : 'none') === q.want; }).length;
    writeFileSync(new URL('./out/summary.json', import.meta.url), JSON.stringify({ questions: questions.length, rules_right: rules, spent_usd: Number(usd.toFixed(4)), failed, models: summary }, null, 2));
});
