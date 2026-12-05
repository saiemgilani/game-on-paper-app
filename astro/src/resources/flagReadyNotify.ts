// The "ready to proof" run (utils/flagReadyNotify.ts says who and what): once an hour from the Worker's cron, read the
// published evidence index, and for each ready flag nobody has voted on (on this evidence), mail every named reviewer
// who has not been mailed about the card's verdict digest. GOP_ADMIN keeps `flagnotify:<flag>` =
// {<account>: [digests mailed, newest first]}, written after each successful send, so a failed send is retried next
// hour and a sent one is never repeated for the same evidence.

import { parseAdminAccounts } from '../utils/adminSession';
import type { FeatureState } from '../utils/features';
import {
    composeReadyEmail, DIGESTS_KEPT, FLAG_EVIDENCE_BASE, hasCurrentVote, mailedDigests, MAX_EMAILS_PER_RUN, notifyKey,
    parseReviewerEmails, previewShots, readyFlags, voteKeyPrefix, type EvidenceIndex,
} from '../utils/flagReadyNotify';

type Mail = { to: string; subject: string; text: string; replyTo?: string };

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
}

export interface FlagNotifyResult { sent: number; failed: number; skipped?: string; ignored?: string[]; ready?: number }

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
    const kv = d.kv;
    if (!kv) return { sent: 0, failed: 0, skipped: 'the GOP_ADMIN KV namespace is not bound' };
    const parsed = parseAdminAccounts(d.accountsRaw);
    if (!parsed || 'error' in parsed) return { sent: 0, failed: 0, skipped: 'no named admin accounts (ADMIN_ACCOUNTS)' };
    const { reviewers, ignored, error } = parseReviewerEmails(d.emailsRaw, parsed.accounts);
    if (error) return { sent: 0, failed: 0, skipped: error };
    if (!reviewers.length) return { sent: 0, failed: 0, skipped: 'no reviewer addresses (FLAG_REVIEW_EMAILS)', ignored };
    const owner = reviewers.find((r) => r.role === 'owner');

    const ready = readyFlags(await getJson(fetchFn, `${FLAG_EVIDENCE_BASE}index.json`) as EvidenceIndex, d.flags);
    let sent = 0, failed = 0;
    // a reviewer whose send failed is not tried again this run, so one bad address costs one attempt an hour
    const down = new Set<string>();
    for (const { flag, digest, entry } of ready) {
        if (sent + failed >= max) break;
        try {
            const record = (await kv.get<Record<string, unknown>>(notifyKey(flag), 'json')) ?? {};
            const due = reviewers.filter((r) => !down.has(r.user) && !mailedDigests(record, r.user).includes(digest));
            if (!due.length) continue;
            // a vote on this evidence means it is past "ready to proof"; read only when an email is due, to keep KV calls few
            const keys = (await kv.list({ prefix: voteKeyPrefix(flag), limit: 10 })).keys;
            if (keys.length && hasCurrentVote(await Promise.all(keys.map((k) => kv.get(k.name, 'json'))), digest)) continue;
            // the card: its screenshots, and its routes and summary where the index predates carrying them
            let card: { summary?: unknown; manifest?: { routes?: unknown } } | null = null;
            try { card = await getJson(fetchFn, `${FLAG_EVIDENCE_BASE}${flag}/evidence.json`) as typeof card; }
            catch (err) { console.error(`flag-ready ${flag}: no card (${err})`); }
            const shots = previewShots(card);
            const about = {
                ...entry,
                summary: entry.summary ?? (typeof card?.summary === 'string' ? card.summary : null),
                routes: entry.routes ?? card?.manifest?.routes,
            };
            for (const reviewer of due) {
                if (sent + failed >= max) break;
                if (sent + failed > 0 && pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
                if (await d.send(composeReadyEmail({ flag, entry: about, shots, reviewer, owner, origin }))) {
                    sent++;
                    record[reviewer.user] = [digest, ...mailedDigests(record, reviewer.user)].slice(0, DIGESTS_KEPT);
                    // after each send, so a later failure or a stopped run never mails this reviewer again for it
                    await kv.put(notifyKey(flag), JSON.stringify(record));
                } else { failed++; down.add(reviewer.user); }
            }
        } catch (err) {
            // one flag's bad data or a KV error never stops the flags after it
            console.error(`flag-ready ${flag}: ${err}`);
        }
    }
    return { sent, failed, ready: ready.length, ...(ignored.length ? { ignored } : {}) };
}
