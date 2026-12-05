// The "ready to proof" run (utils/flagReadyNotify.ts says who and what): once an hour from the Worker's cron, read the
// published evidence index, and for each ready flag nobody has voted on (on this evidence), mail every named reviewer
// who has not been mailed about the card's verdict digest. GOP_ADMIN keeps `flagnotify:<flag>:<account>` =
// [digests mailed, newest first]. A send is claimed in that record before it goes out and released if it fails, so a
// reviewer gets at most one email per digest even when a run stops part way; a failed send is retried next hour (with
// Resend's idempotency key, so one that timed out but went out is not sent twice), and a claim KV would not release is
// marked for retry on a key of its own (retryKey).

import { parseAdminAccounts } from '../utils/adminSession';
import type { FeatureState } from '../utils/features';
import {
    BASELINE_KEY, baselineDigests, composeReadyEmail, DIGESTS_KEPT, FLAG_EVIDENCE_BASE, hasCurrentVote, KEY_WRITE_GAP_MS, mailedDigests, MAX_EMAILS_PER_RUN,
    notifyKey, parseReviewerEmails, previewFlags, previewShots, readyFlags, RETRY_KEY_PREFIX, retryKey, voteKeyPrefix, type EvidenceIndex,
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
    /** the least time between a claim and its release, which write the same key (KEY_WRITE_GAP_MS) */
    keyGapMs?: number;
    /** the run's clock, for a vote's age */
    now?: number;
}

export interface FlagNotifyResult { sent: number; failed: number; skipped?: string; ignored?: string[]; ready?: number; baselined?: number }

type Card = { verdict_digest?: unknown; summary?: unknown; manifest?: { routes?: unknown; requires?: unknown } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** how long a retry marker lasts: a week of hourly runs */
export const RETRY_TTL_S = 7 * 86_400;
const sha256 = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');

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
    const keyGapMs = d.keyGapMs ?? KEY_WRITE_GAP_MS;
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
    // claims a failed send could not release (retryKey): one list a run, almost always empty
    const retry = new Map<string, unknown>();
    if (ready.length) {
        let cursor: string | undefined;
        do {
            const page = await kv.list({ prefix: RETRY_KEY_PREFIX, ...(cursor ? { cursor } : {}) });
            for (const k of page.keys) retry.set(k.name, await kv.get(k.name, 'json'));
            cursor = page.list_complete ? undefined : page.cursor;
        } while (cursor);
    }
    let sent = 0, failed = 0;
    // a reviewer whose send failed is not tried again this run, so one bad address costs one attempt an hour
    const down = new Set<string>();
    for (const { flag, digest, entry } of ready) {
        if (sent + failed >= max) break;
        try {
            const mailed = new Map(await Promise.all(reviewers.filter((r) => !down.has(r.user)).map(
                async (r) => [r.user, mailedDigests(await kv.get(notifyKey(flag, r.user), 'json'))] as const)));
            const due = reviewers.filter((r) => mailed.has(r.user)
                && ((!mailed.get(r.user)!.includes(digest) && baseline[flag] !== digest) || retry.get(retryKey(flag, r.user)) === digest));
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
                if (sent + failed > 0 && pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
                // a vote cast since this flag's check stops the rest of its emails
                if (await voted(flag, digest)) break;
                const key = notifyKey(flag, reviewer.user);
                const rKey = retryKey(flag, reviewer.user);
                const before = mailed.get(reviewer.user)!;
                // built before the claim, so nothing between the claim and the send can leave it claimed unsent
                const mail = composeReadyEmail({ flag, entry: about, shots, reviewer, owner, origin });
                // a send that timed out may still have gone out: its retry carries the same key, and Resend sends a
                // key's request once (24 hours). The key changes with the email, so a new night's text (its run time)
                // is a new email rather than a 409 every hour until the key expires.
                const idempotencyKey = `flag-ready/${flag}/${reviewer.user}/${digest}/${(await sha256(JSON.stringify(mail))).slice(0, 16)}`;
                // claimed before the send: a run that stops after it can never mail this reviewer again for this digest
                await kv.put(key, JSON.stringify([digest, ...before.filter((x) => x !== digest)].slice(0, DIGESTS_KEPT)));
                const claimedAt = Date.now();
                if (await d.send({ ...mail, idempotencyKey })) {
                    sent++;
                    if (retry.has(rKey)) {
                        try { await kv.delete(rKey); retry.delete(rKey); }
                        catch (err) { console.error(`flag-ready ${flag}: ${rKey} not cleared, so this reviewer may be mailed once more (${err})`); }
                    }
                } else {
                    failed++; down.add(reviewer.user);
                    // released, so the next run retries it; a second write to the key waits out KV's one a second
                    const wait = keyGapMs - (Date.now() - claimedAt);
                    if (wait > 0) await sleep(wait);
                    const release = () => (before.length ? kv.put(key, JSON.stringify(before)) : kv.delete(key));
                    // a throttled release (429) is tried once more a second later
                    try { await release(); } catch {
                        await sleep(keyGapMs);
                        try { await release(); } catch (err) {
                            // left claimed, it would skip this reviewer for this evidence for good: a marker on a key of
                            // its own makes them due again next run. It expires in a week, so one left by a flag that
                            // moved on (promoted, voted, new evidence) is not read every run forever.
                            try { await kv.put(rKey, JSON.stringify(digest), { expirationTtl: RETRY_TTL_S }); retry.set(rKey, digest); }
                            catch { console.error(`flag-ready ${flag}: ${key} left claimed and ${rKey} not written (${err}); delete ${key} to retry`); }
                        }
                    }
                }
            }
        } catch (err) {
            // one flag's bad data or a KV error never stops the flags after it
            console.error(`flag-ready ${flag}: ${err}`);
        }
    }
    return { sent, failed, ready: ready.length, ...(ignored.length ? { ignored } : {}) };
}
