import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { FEEDBACK_SENDERS, readCapped } from '../../../utils/feedback';
import {
    applyEdit, cleanEntry, clearPending, describeEdit, editorName, getEntry, LIMITS, listEntries, mergeUpsert, mirrorEntries, pendingIds, saveAndMirror, THREAD_ID,
    type CleanEntry, type FeedbackEntry,
} from '../../../utils/feedbackTracker';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// The site-feedback tracker's API (utils/feedbackTracker.ts), behind /admin like every /admin/api route
// (admin cookie or basic auth) and checked again here.
//
//   GET                         {ok, entries}: every entry, newest first
//   POST {op:'edit', id, rev, as?, status?, note?, prs?, acc?, roadmap?}   the panel: one entry; 409 when
//                               `rev` is not the stored one (someone changed it since the form was drawn)
//   POST {op:'upsert', entries:[{id, created_at, kind, title, page?, text?, sender?, status?, status_at?,
//         note?, prs?, acc?, roadmap?}]}   the ClaudeCowork sync (tools/gop_feedback_sync.py): idempotent,
//                               at most 100; a status only moves with a status_at later than the stored one,
//                               and never once the entry has been changed in the panel (panel_at)
//   POST {op:'resync'}          copy every entry to the Data API again (idempotent)
//
// Every write lands in the admin action log as 'feedback-tracker', by the vetted admin identity, and is
// copied to the Data API (`mirrored`: true, false = kept pending for the next write, 'off' = no token).
// Until the owner binds the GOP_ADMIN namespace (wrangler.jsonc) every call answers 503.
//
// CSRF: a JSON body is not a form type, so a cross-site page cannot send one without a CORS preflight
// this route never answers; the Origin check holds on its own too (basic-auth credentials a browser has
// cached are resent cross-site whatever SameSite says).
const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_BODY = 1024 * 1024;

const SYNC = 'inbox sync';
const failed = (e: any): null => { console.error(`feedback-tracker: write failed (${e?.name ?? 'error'})`); return null; };
const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: NO_STORE });
// optional until the owner adds the binding: the deploy must not depend on it
const store = (): KVNamespace | undefined => (env as { GOP_ADMIN?: KVNamespace }).GOP_ADMIN;
const UNBOUND = "The feedback tracker isn't set up yet: the GOP_ADMIN KV namespace is not bound.";

export const GET: APIRoute = async ({ locals }) => {
    if (locals.adminAuthed !== true) return reply(401, { ok: false, error: 'auth required' });
    const kv = store();
    if (!kv) return reply(503, { ok: false, error: UNBOUND });
    try {
        return reply(200, { ok: true, entries: await listEntries(kv) });
    } catch (e: any) {
        console.error(`feedback-tracker: list failed (${e?.name ?? 'error'})`);
        return reply(500, { ok: false, error: 'could not read the feedback store' });
    }
};

export const POST: APIRoute = async ({ locals, request }) => {
    if (locals.adminAuthed !== true) return reply(401, { ok: false, error: 'auth required' });
    const bad = (error: string, status = 400) => {
        auditAdmin(locals, 'feedback-tracker', `rejected: ${error}`, false);
        return reply(status, { ok: false, error });
    };
    const sentOrigin = request.headers.get('origin');
    if (sentOrigin !== null && sentOrigin !== new URL(request.url).origin) return bad('cross-origin request', 403);
    const kv = store();
    if (!kv) return reply(503, { ok: false, error: UNBOUND });
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return bad('content-type must be application/json', 415);
    let raw: Uint8Array | null;
    try { raw = request.body ? await readCapped(request.body, MAX_BODY) : new Uint8Array(0); } catch { return bad('the body did not arrive in full'); }
    if (raw === null) return bad('the body is too large', 413);
    let body: Record<string, unknown>;
    try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return bad('unreadable JSON'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('body must be an object');

    const actor = locals.adminActor ?? 'admin-cookie';
    const now = new Date().toISOString();
    const token = getSecret('SDV_ADMIN_TOKEN');

    if (body.op === 'edit') {
        const id = String(body.id ?? '');
        if (!THREAD_ID.test(id)) return bad('id must be a thread id');
        // a named account is who it says; the shared login and basic auth can't say who is at the keyboard,
        // so for those the panel sends the name its user picked (the Feedback button's list), else the vetted identity
        const by = editorName(locals.adminUser)
            ?? ((FEEDBACK_SENDERS as readonly unknown[]).includes(body.as) ? String(body.as) : actor);
        const prev = await getEntry(kv, id);
        if (!prev) return bad(`no entry ${id}`, 404);
        const next = applyEdit(prev, body, by, now);
        if (next === 'conflict') {
            // with the entry as it is now, so the panel can show the other change and keep the note
            auditAdmin(locals, 'feedback-tracker', 'rejected: stale rev', false);
            return reply(409, { ok: false, entry: prev, error: 'Someone changed this report since you opened it. Their version is shown and your note is kept: check it, then save again.' });
        }
        if (typeof next === 'string') return bad(next);
        if (next === prev) return reply(200, { ok: true, entry: prev });
        const mirrored = await saveAndMirror(kv, [next], token).catch((e) => failed(e));
        if (mirrored === null) return bad('could not save the change: try again', 500);
        auditAdmin(locals, 'feedback-tracker', `${by}: ${describeEdit(prev, next)}`, true);
        return reply(200, { ok: true, entry: next, mirrored });
    }

    if (body.op === 'upsert') {
        const list = body.entries;
        if (!Array.isArray(list) || list.length === 0 || list.length > LIMITS.batch) return bad(`entries must be a list of 1 to ${LIMITS.batch}`);
        // every entry is checked before anything is written: a bad batch changes nothing
        const clean: CleanEntry[] = [];
        for (const r of list) {
            const c = cleanEntry(r);
            if (typeof c === 'string') return bad(c);
            if (clean.some((x) => x.id === c.id)) return bad(`${c.id}: listed twice`);
            clean.push(c);
        }
        const changed: FeedbackEntry[] = [];
        const moves: string[] = [];
        let created = 0;
        for (const c of clean) {
            const prev = await getEntry(kv, c.id);
            // history says 'inbox sync', not the basic-auth username the sweep signs in with
            const { entry, changed: did } = mergeUpsert(prev, c, SYNC, now);
            if (!did) continue;
            changed.push(entry);
            if (!prev) created++;
            else if (prev.status !== entry.status) moves.push(`${entry.id} ${prev.status}->${entry.status}`);
        }
        const mirrored = await saveAndMirror(kv, changed, token).catch((e) => failed(e));
        if (mirrored === null) return bad('the batch was only partly saved: send it again (it is idempotent)', 500);
        if (changed.length) {
            auditAdmin(locals, 'feedback-tracker',
                `upsert ${clean.length}: ${created} new, ${changed.length - created} updated${moves.length ? `; ${moves.join(', ')}` : ''}`, true);
        }
        return reply(200, { ok: true, created, updated: changed.length - created, unchanged: clean.length - changed.length, mirrored });
    }

    if (body.op === 'resync') {
        const all = await listEntries(kv);
        const mirrored = await mirrorEntries(all, token);
        if (mirrored === true) {
            const marked = new Set(await pendingIds(kv));
            await clearPending(kv, all.filter((e) => marked.has(e.id)));
        }
        auditAdmin(locals, 'feedback-tracker', `resync ${all.length} to the Data API: ${mirrored}`, mirrored !== false);
        return reply(mirrored === false ? 502 : 200, { ok: mirrored !== false, count: all.length, mirrored });
    }

    return bad("op must be 'edit', 'upsert' or 'resync'");
};
