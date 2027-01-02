import type { APIRoute } from 'astro';
import { readCapped } from '../../../utils/feedback';
import { adminStore, canVote } from '../../../utils/flagVotes';
import { applyChanges, loadSplit, loadSplits, readChanges, SPLIT_BODY_MAX, SPLIT_LIMIT, splitKey, splitRateKey, type SplitRecord } from '../../../utils/splitVotes';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// The votes on /admin/splits (utils/splitVotes.ts), behind /admin like every /admin/api route and checked again here.
//
//   GET   everyone's answers, for anyone signed in to the admin area
//   POST  {me, changes: [{f: 'votes/builder', v, at?}]}   puts the caller's changed answers into their own record and
//         answers with it; a named owner or reviewer only. `me` is the account the page was opened with: 409 when the
//         browser has signed in as someone else since, so one person's answers are never saved under another's name.
//
// CSRF: a JSON body needs a CORS preflight this route never answers, and the Origin check holds on its own.
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: NO_STORE });
const UNBOUND = 'Votes can’t be saved yet: the GOP_ADMIN KV namespace is not bound.';
const AGAIN = 'The votes store did not answer. Try again in a moment.';
/** The action log gets one line per sitting, not one per tap. */
const SITTING_MS = 10 * 60 * 1000;

export const GET: APIRoute = async ({ locals }) => {
    if (locals.adminAuthed !== true) return reply(401, { ok: false, error: 'auth required' });
    const kv = adminStore();
    if (!kv) return reply(503, { ok: false, error: UNBOUND });
    try { return reply(200, { ok: true, rows: await loadSplits(kv) }); } catch { return reply(503, { ok: false, error: AGAIN }); }
};

export const POST: APIRoute = async ({ locals, request }) => {
    if (locals.adminAuthed !== true) return reply(401, { ok: false, error: 'auth required' });
    const user = locals.adminUser;
    const bad = (error: string, status = 400) => {
        auditAdmin(locals, 'split-vote', `rejected: ${error}`.slice(0, 200), false);
        return reply(status, { ok: false, error });
    };
    const sentOrigin = request.headers.get('origin');
    if (sentOrigin !== null && sentOrigin !== new URL(request.url).origin) return bad('cross-origin request', 403);
    if (!user || !canVote(user)) return bad('only a named owner or reviewer account can vote; sign in as yourself', 403);
    const kv = adminStore();
    if (!kv) return reply(503, { ok: false, error: UNBOUND });
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return bad('content-type must be application/json', 415);
    let raw: Uint8Array | null;
    try { raw = request.body ? await readCapped(request.body, SPLIT_BODY_MAX) : new Uint8Array(0); } catch { return bad('the body did not arrive in full'); }
    if (raw === null) return bad('the body is too large', 413);
    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return bad('unreadable JSON'); }
    const { me, changes: sent } = (body ?? {}) as { me?: unknown; changes?: unknown };
    const changes = readChanges(sent);
    if (typeof me !== 'string' || !changes) return bad('body must be {me, changes}');
    if (me !== user.user) return bad('this browser is signed in to another account now', 409);
    const now = Date.now();

    // A fixed-window counter like the Flags tab's: concurrent writes can pass a few extra, and a KV hiccup here must
    // not stop a vote.
    try {
        const key = splitRateKey(user.user, Math.floor(now / 1000));
        const used = Number(await kv.get(key)) || 0;
        if (used >= SPLIT_LIMIT.perWindow) return bad(`at most ${SPLIT_LIMIT.perWindow} saves per ${SPLIT_LIMIT.windowS / 60} minutes`, 429);
        await kv.put(key, String(used + 1), { expirationTtl: SPLIT_LIMIT.windowS + 60 });
    } catch { /* counted on the next write */ }

    let had: SplitRecord | null;
    try { had = await loadSplit(kv, user.user); } catch { return reply(503, { ok: false, error: AGAIN }); }
    const row: SplitRecord = { user: user.user, name: user.name, role: user.role, ts: now, ...applyChanges(had, changes, now) };
    // KV takes about one write a second to a key; the page keeps the change and sends it again
    try { await kv.put(splitKey(user.user), JSON.stringify(row)); } catch { return reply(503, { ok: false, error: AGAIN }); }
    if (!had || now - had.ts > SITTING_MS) {
        const n = (o: Record<string, string>) => Object.keys(o).length;
        auditAdmin(locals, 'split-vote', `${n(row.votes)} questions, ${n(row.groups)} groups, ${n(row.levels)} items, ${n(row.stats)} stats, ${n(row.open)} to open or hold, ${n(row.notes)} comments`, true);
    }
    return reply(200, { ok: true, row });
};
