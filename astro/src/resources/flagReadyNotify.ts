// The "ready to proof" run (utils/flagReadyNotify.ts says who and what): once an hour from the Worker's cron, read the
// published evidence index, and for each ready flag nobody has voted on (on this evidence) and no block stands on, mail every named reviewer
// who has not been mailed about the card's verdict digest. GOP_ADMIN keeps `flagnotify:<flag>:<account>` =
// [digests mailed, newest first], written once Resend has accepted the email. The email itself is kept first under
// pendingKey, and every retry until the record says mailed resends it as it was, under the same idempotency key: a
// reviewer gets one email per digest whether an attempt failed, timed out or was cut short by the run, as long as the
// retry comes within Resend's 24 hours and no address or reply policy changed in between (each makes a new key; the
// bound is spelled out at pendingKey).

import { sameProductionBuild } from '../../scripts/lib/evidence-coverage.mjs';
import { evidenceTime } from '../../scripts/lib/evidence-verdict.mjs';
import { parseAdminAccounts } from '../utils/adminSession';
import { listUiAccountsIn } from '../utils/adminAccounts';
import type { FeatureState } from '../utils/features';
import {
    BASELINE_KEY, baselineDigests, composeReadyEmail, DIGESTS_KEPT, backingOff, downKey, FAILED_KEPT_S, failedAt, FLAG_EVIDENCE_BASE, hasCurrentVote, mailedDigests, MAX_EMAILS_PER_RUN,
    NO_REVIEWERS, notifyKey, parseReviewerEmails, withUiReviewers, PENDING_TTL_S, pendingKey, previewFlags, reviewShots, readyFlags, readyIdempotencyKey, overrideKeyPrefix, replyInstruction, reusablePending, voteKeyPrefix,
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

type Card = { method?: unknown; commit?: unknown; servedVersions?: unknown; flag?: unknown; generated_at?: unknown; verdict_digest?: unknown; automated_state?: unknown; summary?: unknown; manifest?: { routes?: unknown; requires?: unknown; privateShots?: unknown; viewer?: unknown } };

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
    const fromSecret = parseReviewerEmails(d.emailsRaw, parsed.accounts);
    if (fromSecret.error) return { sent: 0, failed: 0, skipped: fromSecret.error };
    // the Accounts tab's reviewers, at their own addresses, unless the flag is 'off' (then no KV row is read, as at
    // sign-in). A list that fails leaves the secret's reviewers to be mailed, and says so.
    let ui: Awaited<ReturnType<typeof listUiAccountsIn>> = [];
    if ((d.flags['admin-accounts'] ?? 'off') !== 'off') {
        ui = await listUiAccountsIn(kv);
        if (ui === null) console.error('flag-ready: the Accounts tab\'s reviewers could not be read; mailing the secret\'s only');
    }
    const merged = withUiReviewers(fromSecret.reviewers, parsed.accounts, ui ?? []);
    const reviewers = merged.reviewers;
    const ignored = [...fromSecret.ignored, ...merged.ignored];
    if (!reviewers.length) return { sent: 0, failed: 0, skipped: NO_REVIEWERS, ignored };
    const owner = reviewers.find((r) => r.role === 'owner');

    // a vote on this evidence, or a block that stands, means the flag is past "ready to proof" (votes are one key per
    // voter, spec §4), and the overrides that lift blocks (one per blocked account): every page of both, since the
    // accounts are not capped, so a current vote or a lifting override can sit past the first page
    const ownerUser = parsed.accounts.find((a) => a.role === 'owner')?.u;
    const readAll = async (prefix: string) => {
        const values: unknown[] = [];
        let cursor: string | undefined;
        do {
            const page = await kv.list({ prefix, ...(cursor ? { cursor } : {}) });
            values.push(...await Promise.all(page.keys.map((k) => kv.get(k.name, 'json'))));
            cursor = page.list_complete ? undefined : page.cursor;
        } while (cursor);
        return values;
    };
    const voted = async (flag: string, digest: string) => {
        const votes = await readAll(voteKeyPrefix(flag));
        // overrides only matter under a block; skipping the list otherwise spares KV's daily list budget
        const blocked = votes.some((v) => (v as { decision?: unknown } | null)?.decision === 'block');
        const overrides = blocked ? await readAll(overrideKeyPrefix(flag)) : [];
        // A reviewer may vote after the run starts, between two recipients.
        return hasCurrentVote(votes, digest, Date.now(), overrides, ownerUser);
    };

    const index = await getJson(fetchFn, `${FLAG_EVIDENCE_BASE}index.json`) as EvidenceIndex;
    const ready = readyFlags(index, d.flags);
    // the cutover: the first run with reviewers counts every preview flag on the index, passing or not, as mailed at
    // its current evidence, and sends nothing (BASELINE_KEY). Written only while the key is missing; a run that can't
    // write it, or that reads an index with no preview flags, sends nothing and the next one tries again.
    // read as text: a stored JSON `null` (or text that is not JSON) is a baseline that is there and unreadable, never
    // a missing one to write over
    const stored = await kv.get(BASELINE_KEY);
    let baseline: Record<string, unknown> | null = null;
    if (stored != null) { try { baseline = baselineDigests(JSON.parse(stored)); } catch { /* unreadable: below */ } }
    if (stored == null) {
        const base = previewFlags(index, d.flags);
        if (!base.length) return { sent: 0, failed: 0, skipped: 'no preview flags on the evidence index: baseline not recorded', ...(ignored.length ? { ignored } : {}) };
        await kv.put(BASELINE_KEY, JSON.stringify({ at: new Date(now).toISOString(), index_at: index.generated_at ?? null, flags: Object.fromEntries(base.map((r) => [r.flag, r.digest])) }));
        return { sent: 0, failed: 0, ready: ready.length, baselined: base.length, ...(ignored.length ? { ignored } : {}) };
    }
    // never overwritten: a rewrite would swallow every change since the cutover
    if (!baseline) return { sent: 0, failed: 0, skipped: `${BASELINE_KEY} is unreadable: delete it to record a new baseline`, ...(ignored.length ? { ignored } : {}) };
    let sent = 0, failed = 0;
    // a reviewer whose send failed is not tried again this run, nor for FAILED_BACKOFF_MS after (downKey). One with a
    // failure on record (past its backoff) is left out of the flag loop: working addresses get the run's sends first,
    // then the failing ones get one attempt between them, the longest-ago failure first, on the first flag it is due.
    // A failure moves that reviewer to the back, so failing reviewers take turns, whichever flags they are due on.
    const lastFailed = new Map<string, number>();
    const down = new Set<string>();
    for (const [user, value] of await Promise.all(reviewers.map(async (r) => [r.user, await kv.get(downKey(r.user))] as const))) {
        const at = failedAt(value);
        if (at != null) lastFailed.set(user, at);
        if (backingOff(value, now)) down.add(user);
    }
    const backedOff = down.size;
    type Job = { flag: string; digest: string; about: Parameters<typeof composeReadyEmail>[0]['entry']; shots: Parameters<typeof composeReadyEmail>[0]['shots'] };
    type Reviewer = (typeof reviewers)[number];
    const retries: { reviewer: Reviewer; at: number; job: Job; before: string[] }[] = [];

    // one send; false when a vote cast since the flag's check stops the rest of its emails
    const attempt = async ({ flag, digest, about, shots }: Job, reviewer: Reviewer, before: string[]): Promise<boolean> => {
        if (sent + failed > 0 && pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
        if (await voted(flag, digest)) return false;
        const pKey = pendingKey(flag, reviewer.user, digest);
        const fresh = composeReadyEmail({ flag, entry: about, shots, reviewer, owner, origin });
        // an earlier attempt at this digest (failed, timed out, or cut short by its run) is resent exactly as it was, so
        // Resend sees the same key and the same body and sends it once within its 24 hours; otherwise this email is
        // kept before its first attempt. A kept email whose reply instruction no longer matches (the owner's address
        // removed, or the Flags tab gone live) is written again, and that, like a changed address, makes a new key: the
        // duplicate bound at pendingKey. The address is read fresh each run (FLAG_REVIEW_EMAILS, or the tab's
        // admin:account-email key), never from the record.
        const reply = replyInstruction(reviewer, owner);
        let pending = reusablePending(await kv.get(pKey, 'json'), digest, reply);
        if (!pending) {
            pending = { digest, at: now, reply, subject: fresh.subject, text: fresh.text } satisfies PendingMail;
            await kv.put(pKey, JSON.stringify(pending), { expirationTtl: PENDING_TTL_S });
        }
        const mail = { ...fresh, subject: pending.subject, text: pending.text };
        if (await d.send({ ...mail, idempotencyKey: await readyIdempotencyKey(flag, reviewer.user, digest, mail) })) {
            sent++;
            // recorded only now: until then the reviewer stays due and the next run resends the kept email
            await kv.put(notifyKey(flag, reviewer.user), JSON.stringify([digest, ...before].slice(0, DIGESTS_KEPT)));
            // a working address again: back in the flag loop next run
            if (lastFailed.delete(reviewer.user)) {
                await kv.delete(downKey(reviewer.user)).catch((err) => console.error(`flag-ready ${reviewer.user}: failure record not cleared (${err})`));
            }
        } else {
            failed++; down.add(reviewer.user);
            await kv.put(downKey(reviewer.user), String(now), { expirationTtl: FAILED_KEPT_S })
                .catch((err) => console.error(`flag-ready ${reviewer.user}: backoff not recorded (${err})`));
        }
        return true;
    };

    for (const { flag, digest, entry } of ready) {
        if (sent + failed >= max) break;
        try {
            const mailed = new Map(await Promise.all(reviewers.filter((r) => !down.has(r.user)).map(
                async (r) => [r.user, mailedDigests(await kv.get(notifyKey(flag, r.user), 'json'))] as const)));
            const due = reviewers.filter((r) => mailed.has(r.user) && !mailed.get(r.user)!.includes(digest) && baseline[flag] !== digest);
            if (!due.length) continue;
            // read only when an email is due, to keep KV list calls few
            if (await voted(flag, digest)) continue;
            // the card must be the one the index describes: the branch moves, and a card from another run (or none
            // yet) would show evidence for a different state. Wait for the next hour rather than mail without it.
            let card: Card | null = null;
            try { card = await getJson(fetchFn, `${FLAG_EVIDENCE_BASE}${flag}/evidence.json`) as Card; }
            catch (err) { console.error(`flag-ready ${flag}: no card yet (${err})`); continue; }
            // the digest leaves out the screenshots, so a card republished between the two reads can keep it and be
            // incomplete: it must say passing too
            if (card?.flag !== flag || card.verdict_digest !== digest || card.generated_at !== entry.generated_at
                || typeof card.commit !== 'string' || !/^[a-f0-9]{40}$/.test(card.commit)
                || !Number.isFinite(evidenceTime(card.generated_at))
                || (entry.method === 'local-build'
                    ? card.method !== entry.method || card.commit !== entry.commit
                        // Archived local indexes predate route lists. When present
                        // the list must describe the exact pages in this review.
                        || (entry.routes !== undefined && (!Array.isArray(entry.routes) || !entry.routes.length
                            || JSON.stringify(entry.routes) !== JSON.stringify(card.manifest?.routes)))
                    : !sameProductionBuild(entry, card))) {
                console.info(`flag-ready ${flag}: the card and the index differ; next run`);
                continue;
            }
            if (card.automated_state !== 'passing') { console.info(`flag-ready ${flag}: the card is ${String(card.automated_state)}, not passing; next run`); continue; }
            // A passing verdict cannot override a manifest that withholds
            // screenshots. Check before creating or reusing any pending mail.
            if (card.manifest?.privateShots || card.manifest?.viewer === 'plus') {
                console.info(`flag-ready ${flag}: private review only`);
                continue;
            }
            const shots = await reviewShots(card);
            if (!shots) { console.info(`flag-ready ${flag}: incomplete preview screenshots; next run`); continue; }
            const job: Job = {
                flag, digest, shots,
                about: {
                    ...entry,
                    summary: entry.summary ?? (typeof card.summary === 'string' ? card.summary : null),
                    routes: card.manifest?.routes ?? entry.routes,
                    requires: card.manifest?.requires,
                },
            };
            for (const reviewer of due) {
                const at = lastFailed.get(reviewer.user);
                if (at != null) { retries.push({ reviewer, at, job, before: mailed.get(reviewer.user)! }); continue; }
                if (sent + failed >= max) break;
                if (!(await attempt(job, reviewer, mailed.get(reviewer.user)!))) break;
            }
        } catch (err) {
            // one flag's bad data or a KV error never stops the flags after it
            console.error(`flag-ready ${flag}: ${err}`);
        }
    }
    // the run's one retry goes to the longest-ago failure (the sort is stable: its first due flag first); once a send to
    // it works, its other due flags follow, cap permitting, and a failure or a throw ends it (one try a run). A KV write
    // of the failure that fails leaves its time as it was, so it keeps the turn until KV works again.
    const user = retries.sort((a, b) => a.at - b.at)[0]?.reviewer.user;
    for (const r of retries.filter((x) => x.reviewer.user === user)) {
        if (sent + failed >= max || down.has(r.reviewer.user)) break;
        try { await attempt(r.job, r.reviewer, r.before); }
        catch (err) { console.error(`flag-ready ${r.job.flag}: ${err}`); break; }
    }
    return { sent, failed, ready: ready.length, ...(backedOff ? { backedOff } : {}), ...(ignored.length ? { ignored } : {}) };
}
