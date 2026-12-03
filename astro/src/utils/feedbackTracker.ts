// The site-feedback tracker behind /admin?tab=feedback: every #gop-inbox report (the floating Feedback
// button's posts and the ones written in Discord directly), its status, and what it turned into (PRs, a
// register id, a roadmap id). The live store is the GOP_ADMIN KV namespace, one key per thread
// (`feedback:<threadId>`), shared with the flag-approval votes (`vote:...`). Every change is copied to
// the Data API (PUT /v1/admin/gop-feedback, an admin-scoped key in the SDV_ADMIN_TOKEN secret); a copy
// that fails leaves a `feedback:pending:<threadId>` marker, and the next write re-sends it.
//
// The merge rules (cleanEntry, mergeUpsert, applyEdit) are pure, so test/feedbackTracker.test.ts pins them;
// the I/O helpers at the bottom take the binding as an argument.

import { FEEDBACK_TAGS, type FeedbackType } from './feedback';

export const FEEDBACK_STATUSES = ['new', 'triaged', 'in-progress', 'shipped', 'wont-do'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
    new: 'New', triaged: 'Triaged', 'in-progress': 'In progress', shipped: 'Shipped', 'wont-do': "Won't do",
};
/** still waiting on someone */
export const OPEN_STATUSES: readonly FeedbackStatus[] = ['new', 'triaged', 'in-progress'];
export const FEEDBACK_KINDS = Object.keys(FEEDBACK_TAGS) as FeedbackType[];

/** One line of an entry's history: a status change (status, from), a note, or both. */
export interface FeedbackLogItem {
    at: string;
    /** who made it: the name the panel's user picked, or the vetted admin identity (locals.adminActor) */
    by: string;
    status?: FeedbackStatus;
    from?: FeedbackStatus;
    note?: string;
}

export interface FeedbackEntry {
    /** the #gop-inbox Discord thread id: the entry's stable key and URL fragment */
    id: string;
    created_at: string;
    /** the page the report was sent from ('' when unknown) */
    page: string;
    kind: FeedbackType;
    title: string;
    text: string;
    sender: string;
    status: FeedbackStatus;
    /** when the status was last set or (by the sync) re-asserted: a sync only moves the status when it carries a later time */
    status_at: string;
    /** e.g. 'GOP#554', 'sdv-db#281' or a full https URL */
    prs: string[];
    acc: string | null;
    roadmap: string | null;
    log: FeedbackLogItem[];
    /** +1 on every change: the panel's edits name the rev they were made on, and the mirror keeps the highest */
    rev: number;
    /** when someone last changed it in the panel (null = never): from then on the sync no longer moves its
     *  status or links, so the panel always wins */
    panel_at: string | null;
    updated_at: string;
    updated_by: string;
}

// batch: a full upsert costs ~5 KV operations an entry plus ~3 a retried marker (~650 at the limits), under the
// 1,000 a request may make
export const LIMITS = { title: 200, text: 4000, note: 1000, page: 500, ref: 200, prs: 20, log: 200, batch: 100, retry: 50, name: 40 } as const;
export const THREAD_ID = /^\d{5,25}$/;
const ACC_ID = /^ACC-\d{4}-\d{4}$/;
const PR_REF = /^(?:[A-Za-z][\w.-]{0,40}#\d{1,7}|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d{1,7})$/;

// text Postgres can store: no NUL, and no half of an emoji (a cut, or a lone surrogate in the input, becomes
// U+FFFD), so one entry can never make the Data API refuse a whole batch
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max).toWellFormed() : '');
const optRef = (v: unknown): string | null => str(v, LIMITS.ref) || null;
const isStatus = (v: unknown): v is FeedbackStatus => (FEEDBACK_STATUSES as readonly unknown[]).includes(v);
const iso = (v: unknown): string | null => {
    const s = str(v, 40);
    const t = s ? Date.parse(s) : NaN;
    // a year the Data API can store (an ISO string past 9999 isn't one)
    return t >= Date.UTC(1970, 0, 1) && t < Date.UTC(10000, 0, 1) ? new Date(t).toISOString() : null;
};

/** The PR list from an array or a comma/space separated string; an unrecognised reference is an error. */
export function parsePrs(v: unknown): string[] | string {
    const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : v == null ? [] : null;
    if (items === null) return 'prs must be a list';
    const out = [...new Set(items.map((p) => str(p, LIMITS.ref)).filter(Boolean))];
    if (out.length > LIMITS.prs) return `at most ${LIMITS.prs} PRs`;
    const bad = out.find((p) => !PR_REF.test(p));
    return bad ? `not a PR reference: ${bad}` : out;
}

type Refs = { acc?: string | null; roadmap?: string | null; prs?: string[] };
function refs(raw: Record<string, unknown>): Refs | string {
    const out: Refs = {};
    if ('acc' in raw) {
        out.acc = optRef(raw.acc);
        if (out.acc && !ACC_ID.test(out.acc)) return 'acc must look like ACC-2026-0133';
    }
    if ('roadmap' in raw) out.roadmap = optRef(raw.roadmap);
    if ('prs' in raw) {
        const prs = parsePrs(raw.prs);
        if (typeof prs === 'string') return prs;
        out.prs = prs;
    }
    return out;
}

export type CleanEntry = Pick<FeedbackEntry, 'id' | 'created_at' | 'page' | 'kind' | 'title' | 'text' | 'sender'> & Refs & {
    status?: FeedbackStatus; status_at?: string; note?: string;
};

/** An entry from the sync script or a new report, or why it is refused. Status and note are handled by mergeUpsert. */
export function cleanEntry(raw: unknown): CleanEntry | string {
    if (!raw || typeof raw !== 'object') return 'entry must be an object';
    const r = raw as Record<string, unknown>;
    const id = str(r.id, 30);
    if (!THREAD_ID.test(id)) return 'id must be the Discord thread id';
    const kind = str(r.kind, 20) as FeedbackType;
    if (!FEEDBACK_KINDS.includes(kind)) return `${id}: kind must be one of ${FEEDBACK_KINDS.join(', ')}`;
    const title = str(r.title, LIMITS.title);
    if (!title) return `${id}: title is required`;
    const created = iso(r.created_at);
    if (!created) return `${id}: created_at must be an ISO date`;
    const page = str(r.page, LIMITS.page);
    if (page && !/^https?:\/\//.test(page)) return `${id}: page must be a URL`;
    if (r.status !== undefined && !isStatus(r.status)) return `${id}: status must be one of ${FEEDBACK_STATUSES.join(', ')}`;
    const statusAt = r.status_at === undefined ? undefined : iso(r.status_at);
    if (statusAt === null) return `${id}: status_at must be an ISO date`;
    // a far-future time would let one typo win every later sync
    if (statusAt && Date.parse(statusAt) > Date.now() + 86_400_000) return `${id}: status_at is in the future`;
    const rr = refs(r);
    if (typeof rr === 'string') return `${id}: ${rr}`;
    const note = str(r.note, LIMITS.note);
    return {
        id, kind, title, page, created_at: created,
        text: str(r.text, LIMITS.text),
        sender: str(r.sender, LIMITS.name),
        ...rr,
        ...(r.status !== undefined ? { status: r.status as FeedbackStatus } : {}),
        ...(statusAt ? { status_at: statusAt } : {}),
        ...(note ? { note } : {}),
    };
}

function bump(e: FeedbackEntry, by: string, now: string, item?: FeedbackLogItem): FeedbackEntry {
    return { ...e, log: item ? [...e.log, item].slice(-LIMITS.log) : e.log, rev: e.rev + 1, updated_at: now, updated_by: by };
}

/**
 * The sync script's upsert (and a new report's), idempotent: replaying the same batch changes nothing.
 * - A new id is created ('new' unless a status is given).
 * - An existing entry keeps its title and kind; text, page and sender only fill an empty field.
 * - Until someone edits the entry in the panel (panel_at), the sync keeps its status and links current:
 *   the status moves when the incoming status_at is later than the entry's, PRs are added, and the
 *   register and roadmap ids fill an empty slot. After a panel edit the panel owns all of them, so an
 *   hourly sync can never undo a status, or bring back a link someone removed.
 * - A note is added only if that exact text is not already in the log.
 */
export function mergeUpsert(prev: FeedbackEntry | null, inc: CleanEntry, by: string, now: string): { entry: FeedbackEntry; changed: boolean } {
    const { status, status_at, note, prs, acc, roadmap, ...fields } = inc;
    if (!prev) {
        const s = status ?? 'new';
        const base: FeedbackEntry = {
            ...fields, status: s, status_at: status_at ?? now, prs: prs ?? [], acc: acc ?? null, roadmap: roadmap ?? null,
            log: [], rev: 0, panel_at: null, updated_at: now, updated_by: by,
        };
        return { entry: bump(base, by, now, { at: now, by, status: s, ...(note ? { note } : {}) }), changed: true };
    }
    const synced = !prev.panel_at;
    const next: FeedbackEntry = {
        ...prev,
        text: prev.text || fields.text,
        page: prev.page || fields.page,
        sender: prev.sender || fields.sender,
        ...(synced ? {
            prs: [...new Set([...prev.prs, ...(prs ?? [])])].slice(0, LIMITS.prs),
            acc: prev.acc ?? acc ?? null,
            roadmap: prev.roadmap ?? roadmap ?? null,
        } : {}),
    };
    // a same-status time ahead of now (the sweep's clock, a typo) waits until it is past, so it can't hold
    // back a real change dated before it
    const later = synced && status !== undefined && status_at !== undefined && status_at > prev.status_at
        && (status !== prev.status || status_at <= now);
    const moved = later && status !== prev.status;
    const newNote = note && !prev.log.some((l) => l.note === note) ? note : undefined;
    // a later time for the same status still advances status_at (with no history line), so a delayed
    // copy of an older, different status can't then move the entry past it
    if (later) { next.status = status; next.status_at = status_at; }
    const fieldsChanged = (['text', 'page', 'sender', 'acc', 'roadmap', 'status_at'] as const).some((k) => next[k] !== prev[k])
        || next.prs.join() !== prev.prs.join();
    if (!moved && !newNote && !fieldsChanged) return { entry: prev, changed: false };
    const item = moved || newNote
        ? { at: now, by, ...(moved ? { from: prev.status, status } : {}), ...(newNote ? { note: newNote } : {}) }
        : undefined;
    return { entry: bump(next, by, now, item), changed: true };
}

/**
 * An edit from the panel: a status, a note, and/or the PR / register / roadmap links (PRs are the full
 * list, so one can be removed). `raw.rev` must be the rev the form was drawn from: an edit made on an
 * entry someone has changed since is refused ('conflict') instead of silently undoing their change.
 */
export function applyEdit(prev: FeedbackEntry, raw: Record<string, unknown>, by: string, now: string): FeedbackEntry | string {
    if (raw.rev !== prev.rev) return 'conflict';
    if (raw.status !== undefined && !isStatus(raw.status)) return `status must be one of ${FEEDBACK_STATUSES.join(', ')}`;
    const rr = refs(raw);
    if (typeof rr === 'string') return rr;
    const note = str(raw.note, LIMITS.note);
    const moved = raw.status !== undefined && raw.status !== prev.status;
    const next: FeedbackEntry = { ...prev, ...rr };
    if (moved) { next.status = raw.status as FeedbackStatus; next.status_at = now; }
    const linksChanged = next.prs.join() !== prev.prs.join() || next.acc !== prev.acc || next.roadmap !== prev.roadmap;
    if (!moved && !note && !linksChanged) return prev;
    const item = moved || note
        ? { at: now, by, ...(moved ? { from: prev.status, status: next.status } : {}), ...(note ? { note } : {}) }
        : undefined;
    // a note alone leaves the sync in charge; a status or link change hands the entry to the panel
    if (moved || linksChanged) next.panel_at = now;
    return bump(next, by, now, item);
}

/** One line for the admin action log. */
export function describeEdit(prev: FeedbackEntry, next: FeedbackEntry): string {
    const parts = [`${next.id} "${next.title.slice(0, 60)}"`];
    if (prev.status !== next.status) parts.push(`${prev.status} -> ${next.status}`);
    const last = next.log.at(-1);
    if (last && last !== prev.log.at(-1) && last.note) parts.push(`note: ${last.note.slice(0, 80)}`);
    if (prev.prs.join() !== next.prs.join()) parts.push(`prs: ${next.prs.join(' ') || '-'}`);
    if (prev.acc !== next.acc) parts.push(`acc: ${next.acc ?? '-'}`);
    if (prev.roadmap !== next.roadmap) parts.push(`roadmap: ${next.roadmap ?? '-'}`);
    return parts.join('; ');
}

/** Where a PR reference points. 'GOP#n' is this site's repo; other 'repo#n' are SportsDataverse repos. */
export function prUrl(ref: string): string {
    if (ref.startsWith('https://')) return ref;
    const [repo, n] = ref.split('#');
    const full = /^gop$/i.test(repo) ? 'saiemgilani/game-on-paper-app' : `sportsdataverse/${repo}`;
    return `https://github.com/${full}/pull/${n}`;
}

// ---- I/O ----

/** a named account's display name (it signs its own edits); null for the shared login and the service account */
export const editorName = (u: { name: string; role: string } | undefined): string | null =>
    u && u.role !== 'service' ? u.name : null;

export const kvKey = (id: string) => `feedback:${id}`;
export const pendingKey = (id: string) => `feedback:pending:${id}`;

async function listNames(kv: KVNamespace, prefix: string): Promise<string[]> {
    const names: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await kv.list({ prefix, cursor });
        names.push(...page.keys.map((k) => k.name));
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return names;
}

/** Every entry, newest first. ponytail: one list + a get per key, fine for a few hundred reports; an index key if it grows. */
export async function listEntries(kv: KVNamespace): Promise<FeedbackEntry[]> {
    const names = (await listNames(kv, 'feedback:')).filter((n) => THREAD_ID.test(n.slice('feedback:'.length)));
    const all = await Promise.all(names.map((n) => kv.get<FeedbackEntry>(n, READ)));
    return all.filter((e): e is FeedbackEntry => e !== null).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

// ponytail: KV has no compare-and-swap and a location may serve a read up to cacheTtl old, so two writers
// inside that window can still lose one write: the lowest TTL KV allows (30 s) narrows it. A Durable
// Object or a D1 `UPDATE ... WHERE rev = ?` closes it, if that ever matters.
const READ = { type: 'json', cacheTtl: 30 } as const;
export const getEntry = (kv: KVNamespace, id: string) => kv.get<FeedbackEntry>(kvKey(id), READ);

export const MIRROR_URL = 'https://data.sportsdataverse.org/v1/admin/gop-feedback';

/**
 * Copy entries to the Data API: true when it took them, false when it refused or did not answer,
 * 'off' with no token set. Never throws: KV is the store the panel reads, the mirror is a copy.
 */
export async function mirrorEntries(entries: FeedbackEntry[], token: string | undefined): Promise<boolean | 'off'> {
    if (!token) return 'off';
    if (entries.length === 0) return true;
    try {
        for (let i = 0; i < entries.length; i += LIMITS.batch) {
            const res = await fetch(MIRROR_URL, {
                method: 'PUT',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ entries: entries.slice(i, i + LIMITS.batch) }),
                signal: AbortSignal.timeout(10000),
            });
            if (!res.ok) { console.error(`feedback-tracker: mirror answered ${res.status}`); return false; }
        }
        return true;
    } catch (e: any) {
        console.error(`feedback-tracker: mirror unreachable (${e?.name ?? 'error'})`);
        return false;
    }
}

/**
 * Save changed entries, then copy them and every earlier copy that failed to the Data API. Each entry is
 * marked pending before the copy and unmarked only once the Data API took it, so a failed or cut-off copy
 * is re-sent by the next write (or the panel's Resync). The Data API keeps the highest rev, so a re-send
 * or an out-of-order one never rolls a row back.
 */
export async function saveAndMirror(kv: KVNamespace, changed: FeedbackEntry[], token: string | undefined): Promise<boolean | 'off'> {
    // marker first: if its write fails the entry isn't saved either, so a replay of the batch still sees a
    // change and copies it (marked after, a saved entry with no marker would replay as unchanged, uncopied)
    for (const e of changed) {
        if (token) await kv.put(pendingKey(e.id), String(e.rev));
        await kv.put(kvKey(e.id), JSON.stringify(e));
    }
    if (!token) return 'off';
    // KV's list can trail a put by up to a minute: the entries changed here go out whether or not their
    // marker is listed yet, and the listed markers add the ones an earlier write failed to copy
    // (at most LIMITS.retry of those a call, to stay inside a request's KV budget while the API is down)
    const mine = new Map(changed.map((e) => [e.id, e]));
    const earlier = (await pendingIds(kv)).filter((id) => !mine.has(id)).slice(0, LIMITS.retry);
    const toSend = [...changed, ...(await Promise.all(earlier.map((id) => getEntry(kv, id)))).filter((e): e is FeedbackEntry => e !== null)];
    const ok = await mirrorEntries(toSend, token);
    // unmark only the earlier writes' entries: KV takes one write a second per key, so deleting the marker
    // this request just put would be refused. Ours stays for one idempotent re-send by the next write
    if (ok === true) await clearPending(kv, toSend.filter((e) => !mine.has(e.id)));
    return ok;
}

export const pendingIds = async (kv: KVNamespace) => (await listNames(kv, 'feedback:pending:')).map((n) => n.slice('feedback:pending:'.length));

/**
 * Unmark entries the Data API took, but only up to the rev it was sent: a marker a later write set (its
 * own copy failed), or one a stale cached read sent an older rev for, stays for the next write.
 */
export async function clearPending(kv: KVNamespace, sent: FeedbackEntry[]): Promise<void> {
    // never throws: a marker left behind only means one more idempotent re-send
    await Promise.all(sent.map(async (e) => {
        try {
            const marked = await kv.get(pendingKey(e.id), { cacheTtl: 30 });
            if (marked !== null && Number(marked) <= e.rev) await kv.delete(pendingKey(e.id));
        } catch (err: any) {
            console.error(`feedback-tracker: unmark failed (${err?.name ?? 'error'})`);
        }
    }));
}

/**
 * A report Discord just took becomes a 'new' entry (POST /admin/api/feedback). Fail-open: any error is
 * logged by name and swallowed, so a tracker outage never turns a posted report into a failure.
 */
export async function recordReport(
    kv: KVNamespace | undefined,
    token: string | undefined,
    threadId: string,
    report: { type: FeedbackType; title: string; message: string; sender: string; page: string; actor: string },
): Promise<FeedbackEntry | null> {
    if (!kv) return null;
    if (!THREAD_ID.test(threadId)) { console.error('feedback-tracker: no thread id in the Discord reply'); return null; }
    try {
        const now = new Date().toISOString();
        const inc = cleanEntry({
            id: threadId, created_at: now, page: report.page, kind: report.type,
            title: report.title, text: report.message, sender: report.sender,
        });
        if (typeof inc === 'string') { console.error(`feedback-tracker: report refused (${inc})`); return null; }
        const { entry, changed } = mergeUpsert(await getEntry(kv, threadId), inc, report.sender || report.actor, now);
        if (changed) await saveAndMirror(kv, [entry], token);
        return entry;
    } catch (e: any) {
        console.error(`feedback-tracker: could not record ${threadId} (${e?.name ?? 'error'})`);
        return null;
    }
}
