import type { APIRoute } from 'astro';
import { readCapped } from '../../../utils/feedback';
import { FLAGS } from '../../../utils/features';
import { FLAG_EVIDENCE } from '../../../utils/flagEvidence';
import {
    adminStore, appendLog, basisOf, canVote, checkBlockers, gateKey, gateStamps, gateStates, isOwner, loadCard, noteKey, noteRevKey, noteStamp,
    overrideKey, parseGate, parseNote, parseVote, readFlag, tabDigest, voteKey, WRITE_LIMIT, writeRateKey,
    type Gate, type Note, type Override, type Vote,
} from '../../../utils/flagVotes';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// The Flags tab's writes (utils/flagVotes.ts; spec ACC-2026-0134 §3-§4), behind /admin like every /admin/api route
// and checked again here. Only a named account (owner or reviewer) writes; the service account and the shared
// login read the tab but cannot vote, override, clear a gate or edit a note.
//
//   POST {op:'vote', flag, decision, reason?, spotcheck?, digest}   approve | abstain | block | withdraw on the
//        evidence the page showed: 409 when `digest` is no longer the flag's (the evidence, a note or a gate moved)
//   POST {op:'override', flag, user, reason, digest}   owner only: override another person's current block
//   POST {op:'gate', flag, gate, cleared, note?, link?}   mark one of the manifest's gates (E8) cleared or open
//   POST {op:'note', flag, rev, text, lag?, backfill?}   the caveat and backfill note (E9); 409 on a stale `rev`
//
// Every write is logged first (an orphan log line is harmless, a missing one is not) in the append-only log, then stored, and lands in the admin action log under the account's name.
// CSRF: a JSON body needs a CORS preflight this route never answers, and the Origin check holds on its own.
const NO_STORE = { 'Cache-Control': 'no-store' };
const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: NO_STORE });
const UNBOUND = "Votes aren't set up yet: the GOP_ADMIN KV namespace is not bound.";

export const POST: APIRoute = async ({ locals, request }) => {
    if (locals.adminAuthed !== true) return reply(401, { ok: false, error: 'auth required' });
    const user = locals.adminUser;
    const bad = (error: string, status = 400, action = 'flag-vote') => {
        auditAdmin(locals, action, `rejected: ${error}`.slice(0, 200), false);
        return reply(status, { ok: false, error });
    };
    const sentOrigin = request.headers.get('origin');
    if (sentOrigin !== null && sentOrigin !== new URL(request.url).origin) return bad('cross-origin request', 403);
    if (!user || !canVote(user)) return bad('only a named owner or reviewer account can do this; sign in as yourself', 403);
    const kv = adminStore();
    if (!kv) return reply(503, { ok: false, error: UNBOUND });
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return bad('content-type must be application/json', 415);
    let raw: Uint8Array | null;
    try { raw = request.body ? await readCapped(request.body, 64 * 1024) : new Uint8Array(0); } catch { return bad('the body did not arrive in full'); }
    if (raw === null) return bad('the body is too large', 413);
    let body: Record<string, unknown>;
    try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return bad('unreadable JSON'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('body must be an object');

    const flag = String(body.flag ?? '');
    if (FLAGS[flag] !== 'preview' || !FLAG_EVIDENCE[flag]) return bad('flag must be a preview flag in the evidence manifest');
    const gateNames = FLAG_EVIDENCE[flag].gates ?? [];
    const ts = new Date().toISOString();
    const now = Date.parse(ts);

    // ponytail: a fixed-window counter, read then written, like the feedback route's; concurrent writes can pass a
    // few extra. Fail-open: a KV hiccup must not stop a vote.
    try {
        const key = writeRateKey(user.user, Math.floor(now / 1000));
        const used = Number(await kv.get(key)) || 0;
        if (used >= WRITE_LIMIT.perWindow) return bad(`at most ${WRITE_LIMIT.perWindow} changes per ${WRITE_LIMIT.windowS / 60} minutes`, 429);
        await kv.put(key, String(used + 1), { expirationTtl: WRITE_LIMIT.windowS + 60 });
    } catch { /* counted on the next write */ }

    const store = await readFlag(kv, flag, gateNames);
    const gates = gateStates(gateNames, store.gates);

    if (body.op === 'gate') {
        const g = parseGate(body, gateNames);
        if (typeof g === 'string') return bad(g, 400, 'flag-gate');
        const was = store.gates[g.gate];
        if ((was?.cleared === true) === g.cleared && (was?.note ?? '') === g.note && (was?.link ?? '') === g.link) return reply(200, { ok: true, unchanged: true });
        const rec: Gate = { cleared: g.cleared, note: g.note, link: g.link, by: user.name, ts };
        await appendLog(kv, { kind: 'gate', flag, actor: user.user, ts, gate: g.gate, cleared: g.cleared, note: g.note, link: g.link });
        await kv.put(gateKey(flag, g.gate), JSON.stringify(rec));
        auditAdmin(locals, 'flag-gate', `${flag} ${g.gate} ${g.cleared ? 'cleared' : 'reopened'}: ${g.note}`, true);
        return reply(200, { ok: true });
    }

    if (body.op === 'note') {
        const have = store.note?.rev ?? 0;
        if (body.rev !== have) return reply(409, { ok: false, note: store.note, error: 'Someone changed this note since you opened it. Reload, check their version, then save again.' });
        const n = parseNote(body);
        if (typeof n === 'string') return bad(n, 400, 'flag-note');
        // a save that changes nothing is not a revision: it would stale every vote for no reason
        const old = store.note;
        if (old ? JSON.stringify([old.text, old.lag, old.backfill]) === JSON.stringify([n.text, n.lag, n.backfill]) : !n.text && !n.lag && !n.backfill.length) {
            return reply(200, { ok: true, rev: have, unchanged: true });
        }
        const rec: Note = { ...n, rev: have + 1, by: user.name, ts };
        await appendLog(kv, { kind: 'note', flag, actor: user.user, ts, rev: rec.rev, text: rec.text, lag: rec.lag, backfill: rec.backfill });
        await kv.put(noteRevKey(flag, rec.rev), JSON.stringify(rec));
        await kv.put(noteKey(flag), JSON.stringify(rec));
        auditAdmin(locals, 'flag-note', `${flag} rev ${rec.rev}`, true);
        return reply(200, { ok: true, rev: rec.rev });
    }

    if (body.op !== 'vote' && body.op !== 'override') return bad("op must be 'vote', 'override', 'gate' or 'note'");

    // a vote or an override is on the evidence the page showed, never on evidence that moved since
    const card = await loadCard(flag);
    if (!card || typeof card.verdict_digest !== 'string') return bad('no evidence card for this flag yet', 409);
    const stamps = gateStamps(gateNames, store.gates);
    const digest = await tabDigest(card.verdict_digest, noteStamp(store.note), stamps);
    if (body.digest !== digest) {
        return reply(409, { ok: false, digest, error: 'The evidence, the note or a gate changed since you opened this page. Reload to see what changed, then vote again.' });
    }

    if (body.op === 'override') {
        if (!isOwner(user)) return bad('only the owner can override a block', 403, 'flag-override');
        const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
        if (!reason) return bad('an override needs a written reason', 400, 'flag-override');
        const target = store.votes.find((v) => v.user === String(body.user ?? ''));
        // a stale block still stands (utils/flagVotes.ts tally), so the owner can override it too
        if (!target || target.decision !== 'block' || target.user === user.user) {
            return bad('there is no block by someone else to override', 400, 'flag-override');
        }
        const rec: Override = { flag, user: target.user, by: user.name, reason, block_ts: target.ts, ...(target.id ? { block_id: target.id } : {}), ts };
        await appendLog(kv, { kind: 'override', flag, actor: user.user, ts, user: target.user, reason, digest });
        await kv.put(overrideKey(flag, target.user), JSON.stringify(rec));
        auditAdmin(locals, 'flag-override', `${flag}: overrode ${target.user}'s block: ${reason}`, true);
        return reply(200, { ok: true });
    }

    const v = parseVote(body);
    if (typeof v === 'string') return bad(v);
    if (v.decision === 'approve') {
        // the automated evidence gates a human approval (spec §3): an approve on failing checks would never count
        const blockers = checkBlockers(card, gates, store.note, now);
        if (blockers.length) return bad(`the checks don't allow an approve yet: ${blockers.join('; ')}`, 409);
    }
    const vote: Vote = {
        flag, user: user.user, name: user.name, role: user.role, ...v, digest, card_digest: card.verdict_digest, ts, id: crypto.randomUUID(),
        basis: basisOf(card, stamps, store.note),
    };
    await appendLog(kv, { kind: 'vote', flag, actor: user.user, ts, decision: v.decision, reason: v.reason, spotcheck: v.spotcheck, digest, card_digest: card.verdict_digest });
    await kv.put(voteKey(flag, user.user), JSON.stringify(vote));
    auditAdmin(locals, 'flag-vote', `${flag} ${v.decision}${v.reason ? `: ${v.reason}` : v.spotcheck ? `: ${v.spotcheck}` : ''}`, true);
    return reply(200, { ok: true, vote });
};
