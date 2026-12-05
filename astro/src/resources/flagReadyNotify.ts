// The "ready to proof" run (utils/flagReadyNotify.ts says who and what): once an hour from the Worker's cron, read the
// published evidence index, and for each ready flag nobody has voted on, mail every named reviewer whose last email for
// that flag was about a different verdict digest. GOP_ADMIN keeps `flagnotify:<flag>` = {<account>: <digest>}, written
// per successful send, so a failed send is retried next hour and a sent one is never repeated for the same evidence.

import { parseAdminAccounts } from '../utils/adminSession';
import type { FeatureState } from '../utils/features';
import {
    composeReadyEmail, FLAG_EVIDENCE_BASE, MAX_EMAILS_PER_RUN, notifyKey, parseReviewerEmails, previewShots, readyFlags,
    voteKeyPrefix, type EvidenceIndex,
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
    if (!d.kv) return { sent: 0, failed: 0, skipped: 'the GOP_ADMIN KV namespace is not bound' };
    const parsed = parseAdminAccounts(d.accountsRaw);
    if (!parsed || 'error' in parsed) return { sent: 0, failed: 0, skipped: 'no named admin accounts (ADMIN_ACCOUNTS)' };
    const { reviewers, ignored, error } = parseReviewerEmails(d.emailsRaw, parsed.accounts);
    if (error) return { sent: 0, failed: 0, skipped: error };
    if (!reviewers.length) return { sent: 0, failed: 0, skipped: 'no reviewer addresses (FLAG_REVIEW_EMAILS)', ignored };
    const owner = reviewers.find((r) => r.role === 'owner');

    const ready = readyFlags(await getJson(fetchFn, `${FLAG_EVIDENCE_BASE}index.json`) as EvidenceIndex, d.flags);
    let sent = 0, failed = 0;
    for (const { flag, digest, entry } of ready) {
        if (sent + failed >= max) break;
        const record = (await d.kv.get<Record<string, string>>(notifyKey(flag), 'json')) ?? {};
        const due = reviewers.filter((r) => record[r.user] !== digest);
        if (!due.length) continue;
        // a flag someone has voted on is past "ready to proof"; listed only when an email is due, to keep KV list calls few
        if ((await d.kv.list({ prefix: voteKeyPrefix(flag), limit: 1 })).keys.length) continue;
        // the card: its screenshots, and its routes and summary where the index predates carrying them
        let card: { summary?: string | null; manifest?: { routes?: string[] } } | null = null;
        try { card = await getJson(fetchFn, `${FLAG_EVIDENCE_BASE}${flag}/evidence.json`) as typeof card; }
        catch (err) { console.error(`flag-ready ${flag}: no card (${err})`); }
        const shots = previewShots(card);
        const about = { ...entry, summary: entry.summary ?? card?.summary, routes: entry.routes ?? card?.manifest?.routes };
        let changed = false;
        for (const reviewer of due) {
            if (sent + failed >= max) break;
            if (await d.send(composeReadyEmail({ flag, entry: about, shots, reviewer, owner, origin }))) {
                record[reviewer.user] = digest; changed = true; sent++;
            } else failed++;
        }
        if (changed) await d.kv.put(notifyKey(flag), JSON.stringify(record));
    }
    return { sent, failed, ready: ready.length, ...(ignored.length ? { ignored } : {}) };
}
