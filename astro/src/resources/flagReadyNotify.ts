// The "ready to proof" run (utils/flagReadyNotify.ts says who and what): once an hour from the Worker's cron, read the
// published evidence index, and for each ready flag nobody has voted on (on this evidence), mail every named reviewer
// who has not been mailed about the card's verdict digest. GOP_ADMIN keeps `flagnotify:<flag>:<account>` =
// [digests mailed, newest first], written once Resend has accepted the email. The email itself is kept first under
// pendingKey, and every retry until the record says mailed resends it as it was, under the same idempotency key: a
// reviewer gets one email per digest whether an attempt failed, timed out or was cut short by the run.

import { parseAdminAccounts } from '../utils/adminSession';
import type { FeatureState } from '../utils/features';
import {
    BASELINE_KEY, baselineDigests, composeReadyEmail, DIGESTS_KEPT, backingOff, downKey, FAILED_KEPT_S, failedAt, failedFirst, FLAG_EVIDENCE_BASE, hasCurrentVote, mailedDigests, MAX_EMAILS_PER_RUN,
    notifyKey, parseReviewerEmails, PENDING_TTL_S, pendingKey, previewFlags, previewShots, readyFlags, readyIdempotencyKey, reusablePending, voteKeyPrefix,
    type EvidenceIndex, type PendingMail,
} from '../utils/flagReadyNotify';

type Mail = { to: string; subject: string; text: string; replyTo?: string; idempotencyKey?: string };

export interface FlagNotifyDeps {
    kv: KVNamespace | undefined;
    /** the ADMIN_ACCOUNTS and FLAG_REVIEW_EMAILS secrets */
    accountsRaw: string | undefined;
    emailsRaw: string | undefined;
    flags: Record<string, FeatureState>;
    send: (msg: Mail) => Promise<boolean>;
    fetchFn?: typeof fetch;
    origin?: string;
    maxEmails?: number;
    /** a pause between sends: Resend takes about two requests a second */
    pauseMs?: number;
    /** the run's clock (the cron's scheduled time), for a vote's age and the failure backoff */
    now?: number;
}

export interface FlagNotifyResult { sent: number; failed: number; skipped?: string; ignored?: string[]; ready?: number; baselined?: number; backedOff?: number }

type Card = { verdict_digest?: unknown; summary?: unknown; manifest?: { routes?: unknown; requires?: unknown } };

async function getJson(fetchFn: typeof fetch, url: string): Promise<unknown> {
    const r = await fetchFn(url, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
}

export async function runFlagReadyNotify(d: FlagNotifyDeps): Promise<FlagNotifyResult> {
    const fetchFn = d.fetchFn ?? fetch;
    const origin = d.origin ?? 'https://gameonpaper.com';
    const max = d.maxEmails ?? MAX_EMAILS_PER_RUN;
    const pauseMs = d.pauseMs ?? 600;
    const now = d.now ?? Date.now();
    const kv = d.kv;
    if (!kv) return { sent: 0, failed: 0, skipped: 'the GOP_ADMIN KV namespace is not bound' };
    const parsed = parseAdminAccounts(d.accountsRaw);
    if (!parsed || 'error' in parsed) return { sent: 0, failed: 0, skipped: 'no named admin accounts (ADMIN_ACCOUNTS)' };
    const { reviewers, ignored, error } = parseReviewerEmails(d.emailsRaw, parsed.accounts);
    if (error) return { sent: 0, failed: 0, skipped: error };
    if (!reviewers.length) return { sent: 0, failed: 0, skipped: 'no reviewer addresses (FLAG_REVIEW_EMAILS)', ignored };
    const owner = reviewers.find((r) => r.role === 'owner');

    // a vote on this evidence means the flag is past "ready to proof" (votes are one key per voter, spec §4)
    // every page of them: the accounts are not capped, so a current vote can sit past the first page
    const voted = async (flag: string, digest: string) => {
        let cursor: string | undefined;
        do {
            const page = await kv.list({ prefix: voteKeyPrefix(flag), ...(cursor ? { cursor } : {}) });
            if (page.keys.length && hasCurrentVote(await Promise.all(page.keys.map((k) => kv.get(k.name, 'json'))), digest, now)) return true;
            cursor = page.list_complete ? undefined : page.cursor;
        } while (cursor);
        return false;
    };

    const index = await getJson(fetchFn, `${FLAG_EVIDENCE_BASE}index.json`) as EvidenceIndex;
    const ready = readyFlags(index, d.flags);
    // the cutover: the first run with reviewers counts every preview flag on the index, passing or not, as mailed at
    // its current evidence, and sends nothing (BASELINE_KEY). Written only while the key is missing; a run that can't
    // write it, or that reads an index with no preview flags, sends nothing and the next one tries again.
    const stored = await kv.get(BASELINE_KEY, 'json');
    const baseline = baselineDigests(stored);
    if (stored == null) {
        const base = previewFlags(index, d.flags);
        if (!base.length) return { sent: 0, failed: 0, skipped: 'no preview flags on the evidence index: baseline not recorded', ...(ignored.length ? { ignored } : {}) };
        await kv.put(BASELINE_KEY, JSON.stringify({ at: new Date(now).toISOString(), index_at: index.generated_at ?? null, flags: Object.fromEntries(base.map((r) => [r.flag, r.digest])) }));
        return { sent: 0, failed: 0, ready: ready.length, baselined: base.length, ...(ignored.length ? { ignored } : {}) };
    }
    // never overwritten: a rewrite would swallow every change since the cutover
    if (!baseline) return { sent: 0, failed: 0, skipped: `${BASELINE_KEY} is unreadable: delete it to record a new baseline`, ...(ignored.length ? { ignored } : {}) };
    let sent = 0, failed = 0;
    // a reviewer whose send failed is not tried again this run, nor for FAILED_BACKOFF_MS after (downKey), and is tried
    // after every reviewer with no failure on record: failing addresses can't take the run's sends from working ones
    const lastFailed = new Map<string, number>();
    const down = new Set<string>();
    for (const [user, value] of await Promise.all(reviewers.map(async (r) => [r.user, await kv.get(downKey(r.user))] as const))) {
        const at = failedAt(value);
        if (at != null) lastFailed.set(user, at);
        if (backingOff(value, now)) down.add(user);
    }
    const backedOff = down.size;
    const order = failedFirst(reviewers, lastFailed);
    // the reviewers with a failure on record share one attempt a run, on whichever flag comes first: the rest of the
    // cap stays for working addresses, on this flag or a later one
    let retried = false;
    for (const { flag, digest, entry } of ready) {
        if (sent + failed >= max) break;
        try {
            const mailed = new Map(await Promise.all(reviewers.filter((r) => !down.has(r.user)).map(
                async (r) => [r.user, mailedDigests(await kv.get(notifyKey(flag, r.user), 'json'))] as const)));
            const due = order.filter((r) => mailed.has(r.user) && !mailed.get(r.user)!.includes(digest) && baseline[flag] !== digest);
            if (!due.length) continue;
            // read only when an email is due, to keep KV list calls few
            if (await voted(flag, digest)) continue;
            // the card must be the one the index describes: the branch moves, and a card from another run (or none
            // yet) would show evidence for a different state. Wait for the next hour rather than mail without it.
            let card: Card | null = null;
            try { card = await getJson(fetchFn, `${FLAG_EVIDENCE_BASE}${flag}/evidence.json`) as Card; }
            catch (err) { console.error(`flag-ready ${flag}: no card yet (${err})`); continue; }
            if (card?.verdict_digest !== digest) { console.info(`flag-ready ${flag}: the card and the index differ; next run`); continue; }
            const about = {
                ...entry,
                summary: entry.summary ?? (typeof card.summary === 'string' ? card.summary : null),
                routes: card.manifest?.routes ?? entry.routes,
                requires: card.manifest?.requires,
            };
            const shots = previewShots(card);
            for (const reviewer of due) {
                if (sent + failed >= max) break;
                if (lastFailed.has(reviewer.user)) { if (retried) continue; retried = true; }
                if (sent + failed > 0 && pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
                // a vote cast since this flag's check stops the rest of its emails
                if (await voted(flag, digest)) break;
                const pKey = pendingKey(flag, reviewer.user, digest);
                const fresh = composeReadyEmail({ flag, entry: about, shots, reviewer, owner, origin });
                // an earlier attempt at this digest (failed, timed out, or cut short by its run) is resent exactly as
                // it was, so Resend sees the same key and the same body and sends it once; otherwise this email is
                // kept before its first attempt. The addresses always come from the secret, never from KV.
                let pending = reusablePending(await kv.get(pKey, 'json'), digest);
                if (!pending) {
                    pending = { digest, at: now, subject: fresh.subject, text: fresh.text } satisfies PendingMail;
                    await kv.put(pKey, JSON.stringify(pending), { expirationTtl: PENDING_TTL_S });
                }
                const mail = { ...fresh, subject: pending.subject, text: pending.text };
                if (await d.send({ ...mail, idempotencyKey: await readyIdempotencyKey(flag, reviewer.user, digest, mail) })) {
                    sent++;
                    // recorded only now: until then the reviewer stays due and the next run resends the kept email
                    const before = mailed.get(reviewer.user)!;
                    await kv.put(notifyKey(flag, reviewer.user), JSON.stringify([digest, ...before].slice(0, DIGESTS_KEPT)));
                    // a working address again: back to its usual place in the order
                    if (lastFailed.delete(reviewer.user)) {
                        await kv.delete(downKey(reviewer.user)).catch((err) => console.error(`flag-ready ${reviewer.user}: failure record not cleared (${err})`));
                    }
                } else {
                    failed++; down.add(reviewer.user);
                    await kv.put(downKey(reviewer.user), String(now), { expirationTtl: FAILED_KEPT_S })
                        .catch((err) => console.error(`flag-ready ${reviewer.user}: backoff not recorded (${err})`));
                }
            }
        } catch (err) {
            // one flag's bad data or a KV error never stops the flags after it
            console.error(`flag-ready ${flag}: ${err}`);
        }
    }
    return { sent, failed, ready: ready.length, ...(backedOff ? { backedOff } : {}), ...(ignored.length ? { ignored } : {}) };
}
