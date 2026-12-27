// Which Claude model reads season finder questions (ACC-2026-0457): every hand-answered question in test/fixtures/season-ask-questions.tsv,
// once per model, through the site's own prompt and checks (read.ts), graded against the answer written by hand. It SPENDS MONEY and
// stops at EVAL_MAX_USD.
//   ANTHROPIC_API_KEY=… EVAL_MAX_USD=28 npx vitest run --config vitest.eval.config.ts
//
// Run of 2026-12-23, 396 questions a model, $4.29 with the runs before it. "Silent" is a wrong search with nothing said about it.
//            right  set 6 (never tuned on)  silent  a question   median
//   Haiku     349          47/52              27     $0.00018    1.6 s
//   Sonnet    383          48/52               9     $0.00205    1.2 s   <- season-read.ts uses it
//   Opus      385          49/52               6     $0.00359    1.2 s
// The rules alone then read 40/52 of set 6 with 1 silent; rules first, then the model where they fell short, 47, 48 and 48. Several misses are
// another fair reading ("backs" as running backs, "4000/40"). Sonnet's real ones: a team dropped ("Is Iowa's offense the worst ever?") and
// a college question sent to the NFL ("Carolina QBs with 3000 yards").
//
// Run of 2026-12-26 (evening ET), 811 questions a model, $1.89: a new prompt, and the fixed rules checking each reading (read.ts). Set 6 was no
// longer unseen (its misses are above), so the measure is UNSEEN, sets 8 and 10, which no model had read and nothing was tuned on. A reader
// passes at PASS of them. Graded with the checks as merged; none of them was changed after a result was seen.
//            right      unseen (8, 10)  silent  a question   median
//   Haiku     769/811    175/187          25     $0.00016    1.5 s     short of the 178 it needs; it often reads "over" as "at most"
//   Sonnet    801/810    187/187           0     $0.00210    1.3 s     <- season-read.ts uses it. One call got no answer
// The rules alone get 168/187 (link only), the rules and then Sonnet 185. Claude wrote these questions, so real visitors may ask in ways that
// score lower. Before tuning on any miss in sets 8 or 10, write new ones to measure with.
//
// EVAL_SETS (default all, comma-separated), EVAL_QUESTIONS (default all) and EVAL_MODELS (default all three) narrow it. One JSON line per answer goes to
// eval/out/season-reads.jsonl (git-ignored), so a stopped run goes on where it was; a failed call is not kept, and is asked again.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { askSeasonFinder } from '../src/features/seasonFinder/ask';
import { parseSeasonFinder, seasonFinderSearch, type FinderKind, type FinderLeague } from '../src/features/seasonFinder/filters';
import { READ_SCHEMA, READ_SYSTEM, readFilter, readInput } from '../src/features/seasonFinder/read';
import { finderSetup } from '../src/features/seasonFinder/route';
import { askClaude, CLAUDE_MODELS, claudeMost, type ClaudeModel } from '../src/resources/claude';

vi.mock('cloudflare:workers', () => {
    const store = new Map<string, string>();
    const kv = { get: async (k: string, t?: string) => { const v = store.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k: string, v: string) => { store.set(k, v); }, delete: async (k: string) => { store.delete(k); } };
    return { env: { SDV_API_CACHE: kv, GOP_ADMIN: kv }, waitUntil: () => {}, WorkerEntrypoint: class {}, DurableObject: class {} };
});
vi.mock('astro:env/server', async (orig) => ({ ...(await orig<object>().catch(() => ({}))), getSecret: (n: string) => process.env[n] }));

const OUT = new URL('./out/season-reads.jsonl', import.meta.url);
const MAX = Number(process.env.EVAL_MAX_USD ?? 0);
/** Questions no model has read and no rule or prompt line was written for, and the share of them a reader has to get right (never lowered). */
const UNSEEN = new Set(['8', '10']), PASS = 0.95;
const MODELS = (process.env.EVAL_MODELS?.split(',') ?? Object.keys(CLAUDE_MODELS)) as ClaudeModel[];
/** `prompt` is a digest of what the model was told: a changed prompt asks again, a changed check or answer only grades again. */
interface Line { prompt: string; model: ClaudeModel; page: string; question: string; usd: number; ms: number; raw: unknown }
const PROMPT = createHash('sha256').update(READ_SYSTEM + JSON.stringify(READ_SCHEMA)).digest('hex').slice(0, 8);

const link = (kind: FinderKind, league: FinderLeague, query: string) => { const { options } = finderSetup(kind, league); return `${kind}/${league} ${seasonFinderSearch(parseSeasonFinder(new URLSearchParams(query), options), options)}`; };
const all = readFileSync(new URL('../test/fixtures/season-ask-questions.tsv', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => {
    const [set, rules, page, question, answer, query = '', unused = ''] = l.split('\t');
    const [kind, league] = page.split('/') as [FinderKind, FinderLeague];
    return { set, rules, page, kind, league, question, notice: unused !== '', want: answer === 'none' ? 'none' : link(...answer.split('/') as [FinderKind, FinderLeague], query) };
});
/** A search with its defaults filled in and its conditions in one order: the order they are written in changes nothing but the default sort. */
const same = (search: string) => {
    if (search === 'none') return search;
    const [page, query = ''] = search.split(' '), [kind, league] = page.split('/') as [FinderKind, FinderLeague];
    const f = parseSeasonFinder(new URLSearchParams(query), finderSetup(kind, league).options);
    return `${page} ${JSON.stringify({ ...f, conditions: f.conditions.map((c) => JSON.stringify(c)).sort() })}`;
};
const SETS = process.env.EVAL_SETS?.split(',');
const picked = all.filter((q) => !SETS || SETS.includes(q.set));
const COUNT = Math.min(Number(process.env.EVAL_QUESTIONS ?? picked.length), picked.length);
// spread over the file, so every set and both leagues are in a short run
const questions = Array.from({ length: COUNT }, (_, i) => picked[Math.floor(i * picked.length / COUNT)]);
const lines = () => (existsSync(OUT) ? readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) : []);

test('reading the questions, per model', async () => {
    expect(MAX, 'EVAL_MAX_USD: the most this may spend').toBeGreaterThan(0);
    expect(process.env.ANTHROPIC_API_KEY, 'ANTHROPIC_API_KEY').toBeTruthy();
    mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
    const done = new Set(lines().filter((l) => l.prompt === PROMPT).map((l) => `${l.model}\n${l.page}\n${l.question}`));
    let usd = lines().reduce((n, l) => n + l.usd, 0);
    const failed: Record<string, number> = {};
    // calls under way count at their most, so those made at once can't pass the limit together
    let held = 0;
    const input = (q: (typeof all)[number]) => readInput(q.question, q, finderSetup(q.kind, q.league).current);
    const fits = (model: ClaudeModel, q: (typeof all)[number]) => usd + held + claudeMost(model, READ_SYSTEM, input(q), READ_SCHEMA) <= MAX;
    const ask = async (model: ClaudeModel, q: (typeof all)[number]) => {
        const at = performance.now(), most = claudeMost(model, READ_SYSTEM, input(q), READ_SCHEMA);
        held += most;
        const said = await askClaude({ model, system: READ_SYSTEM, user: input(q), schema: READ_SCHEMA });
        held -= most;
        usd += said.usd;
        if (!said.ok) { appendFileSync(OUT, `${JSON.stringify({ prompt: 'failed', model, page: q.page, question: q.question, usd: said.usd, ms: 0, raw: null } satisfies Line)}\n`); const k = `${model} ${said.reason} ${said.detail ?? ''}`; failed[k] = (failed[k] ?? 0) + 1; return; }
        const line: Line = { prompt: PROMPT, model, page: q.page, question: q.question, usd: said.usd, ms: Math.round(performance.now() - at), raw: said.json };
        appendFileSync(OUT, `${JSON.stringify(line)}\n`);
    };
    // a few at a time per model; the first alone, so the rest find its prompt in the cache
    await Promise.all(MODELS.map(async (model) => {
        const todo = questions.filter((q) => !done.has(`${model}\n${q.page}\n${q.question}`));
        if (todo.length && fits(model, todo[0])) await ask(model, todo.shift()!);
        await Promise.all([0, 1, 2, 3].map(async () => { while (todo.length && fits(model, todo[0]) && Object.values(failed).reduce((a, b) => a + b, 0) < 40) await ask(model, todo.shift()!); }));
    }));
    const byQuestion = new Map(questions.map((q) => [`${q.page}\n${q.question}`, q]));
    // one answer a question and model, however many runs were going at once
    const kept = [...new Map(lines().filter((l) => l.prompt === PROMPT).map((l) => [`${l.model}\n${l.page}\n${l.question}`, l])).values()].flatMap((l) => {
        const q = byQuestion.get(`${l.page}\n${l.question}`);
        if (!q) return [];
        const read = readFilter(l.raw, l.question, finderSetup, q), got = read ? `${read.kind}/${read.league} ${read.link}` : 'none';
        return [{ ...l, set: q.set, rules: q.rules, notice: q.notice, want: q.want, got, unused: read?.unused ?? [], right: same(got) === same(q.want) }];
    });
    const unseen = (l: { set: string; right: boolean; got: string; unused: string[] }[]) => {
        const u = l.filter((x) => UNSEEN.has(x.set)), right = u.filter((x) => x.right).length, whole = all.filter((q) => UNSEEN.has(q.set)).length;
        return { right_unseen: `${right}/${u.length}`, silent_unseen: u.filter((x) => !x.right && x.got !== 'none' && !x.unused.length).length, passes: u.length < whole ? `not measured: ${u.length} of ${whole} asked` : right >= Math.ceil(PASS * whole) };
    };
    const summary = MODELS.map((model) => {
        const l = kept.filter((x) => x.model === model), ms = l.map((x) => x.ms).sort((a, b) => a - b);
        const cost = l.reduce((n, x) => n + x.usd, 0);
        return {
            model, asked: l.length, right: l.filter((x) => x.right).length,
            ...unseen(l),
            // the right search, but a word that changes the question went unmentioned
            right_without_the_notice: l.filter((x) => x.right && x.notice && x.want !== 'none' && !x.unused.length).length,
            // a search where the question has none, or none where it has one
            searched_wrongly: l.filter((x) => x.want === 'none' && x.got !== 'none').length, gave_up_wrongly: l.filter((x) => x.want !== 'none' && x.got === 'none').length,
            // the wrong search with nothing said about it: the kind a reader could miss
            wrong_and_silent: l.filter((x) => !x.right && x.got !== 'none' && !x.unused.length).length,
            usd: Number(cost.toFixed(4)), usd_each: Number((cost / Math.max(1, l.length)).toFixed(5)), ms_median: ms[ms.length >> 1], ms_p95: ms[Math.floor(ms.length * 0.95)],
        };
    });
    const byRules = questions.map((q) => { const r = askSeasonFinder(q.question, q, finderSetup); const got = r.understood ? link(r.kind, r.league, seasonFinderSearch(r.filter, finderSetup(r.kind, r.league).options)) : 'none'; return { ...q, got, unused: r.ignored, right: same(got) === same(q.want) }; });
    const fresh = byRules.filter((q) => UNSEEN.has(q.set));
    // the button is offered where the rules left a word unused or gave up: what a reader ends with then
    const together = Object.fromEntries(MODELS.map((model) => [model, fresh.filter((q) => (q.got !== 'none' && !q.unused.length ? q.right : kept.find((l) => l.model === model && l.page === q.page && l.question === q.question)?.right)).length]));
    const show = (s: string) => decodeURIComponent(s);
    writeFileSync(new URL('./out/misses.txt', import.meta.url), questions.flatMap((q) => {
        const wrong = [...kept.filter((l) => l.page === q.page && l.question === q.question && !l.right).map((l) => `   ${l.model.split('-')[1].padEnd(6)} ${show(l.got)}${l.unused.length ? ` [${l.unused.join('; ')}]` : ''}`), ...byRules.filter((r) => r.page === q.page && r.question === q.question && !r.right).map((r) => `   rules  ${show(r.got)} [${r.unused.join('; ')}]`)];
        return wrong.length ? [`${q.set} ${q.page} ${q.question}\n   want   ${show(q.want)}`, ...wrong] : [];
    }).join('\n'));
    writeFileSync(new URL('./out/summary.json', import.meta.url), JSON.stringify({ prompt: PROMPT, questions: questions.length, rules: { right: byRules.filter((q) => q.right).length, ...unseen(byRules) }, unseen_rules_then_model: together, spent_usd: Number(usd.toFixed(4)), failed, models: summary }, null, 2));
});
