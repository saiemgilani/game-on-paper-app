import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { adminAuthConfig, ownerPostBody } from '../../../utils/adminAuth';
import { FLAGS } from '../../../utils/features';
import { FLAG_EVIDENCE } from '../../../utils/flagEvidence';
import { matchesPublication, openPromotions, PROMOTE_MAX, PROMOTE_RUNS, promotionBody, prUrl, publicationCurrent, readApproval, REQUEST_KEY, REQUEST_TTL_S, startPromotion } from '../../../utils/flagPromotion';
import { adminStore, appendLog, evidenceRevision, loadIndex } from '../../../utils/flagVotes';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// The Flags tab's promotion button (utils/flagPromotion.ts): one pull request that turns on the approved flags named.
//   POST json {flags: [name, ...]}  -> { ok: true, message, runs } once GitHub has taken the request
// The owner's named account only. Every flag must be approved now, on evidence, votes, gates and notes read by this request,
// on a card measured for the inputs its evidence entry lists today, and in no open promotion pull request; one that is not
// refuses the whole batch and says which and why. A card from an earlier build is still good for its 48 hours (E10): the
// pull request says so, and its own evidence job measures the change.
const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, locals }) => {
    const ask = await ownerPostBody(request, locals, 8 * 1024);
    if (ask instanceof Response) return ask;
    const user = locals.adminUser!;
    const bad = (error: string, status = 400) => { auditAdmin(locals, 'flag-promote', `rejected: ${error}`.slice(0, 200), false); return reply(status, { ok: false, error }); };
    const token = getSecret('GH_DISPATCH_TOKEN');
    if (!token) return reply(503, { ok: false, error: 'Promotion is not set up: the GH_DISPATCH_TOKEN secret is not set (docs/secrets.md).' });
    const kv = adminStore();
    if (!kv) return reply(503, { ok: false, error: "Votes aren't set up yet: the GOP_ADMIN KV namespace is not bound." });

    const flags = Array.isArray(ask.flags) ? [...new Set(ask.flags.map(String))] : [];
    if (!flags.length || flags.length > PROMOTE_MAX) return bad(`choose 1 to ${PROMOTE_MAX} features`);
    const unknown = flags.filter((f) => FLAGS[f] !== 'preview' || !FLAG_EVIDENCE[f]);
    if (unknown.length) return bad(`not a preview feature: ${unknown.join(', ').slice(0, 120)}`);

    const cfg = adminAuthConfig();
    const owner = cfg.mode === 'accounts' ? cfg.accounts.find((a) => a.role === 'owner')?.u ?? null : null;
    if (!owner || user.source !== 'secret' || owner !== user.user) return bad('the configured owner only', 403);
    const now = Date.now();
    const [open, index, approvals, asked] = await Promise.all([
        openPromotions(),
        loadIndex(),
        Promise.all(flags.map((f) => readApproval(kv, f, FLAG_EVIDENCE[f].gates ?? [], owner, now))),
        kv.get(REQUEST_KEY),
    ]);
    // `open` null: GitHub's list could not be read. The workflow looks again before it pushes, so that is not a stop.
    const inPr = flags.filter((f) => open?.[f]);
    if (inPr.length) return bad(`already in an open pull request: ${inPr.map((f) => `${f} (${prUrl(open![f])})`).join(', ')}`, 409);
    if (asked) return bad(`the last request is under ${REQUEST_TTL_S / 60} minutes old (${asked}): one at a time, so try again shortly`, 409);
    const not = approvals.filter((a) => a.t.state !== 'approved');
    if (not.length) return bad(`not approved now: ${not.map((a) => `${a.flag} (${[...a.t.blockers, ...a.t.waiting][0] ?? a.t.state})`).join('; ')}`, 409);

    for (const a of approvals) a.revision = await evidenceRevision(index?.flags?.[a.flag], FLAG_EVIDENCE[a.flag], index?.commit, getSecret('APP_VERSION'));
    const changed = approvals.filter((a) => a.revision === 'Inputs changed').map((a) => a.flag);
    if (changed.length) return bad(`its evidence entry changed since it was measured: ${changed.join(', ')}. Wait for the next evidence run`, 409);

    const unverifiable = approvals.filter(a => !matchesPublication(a, index?.flags?.[a.flag], FLAG_EVIDENCE[a.flag]));
    if (unverifiable.length) return bad(`cannot verify published evidence: ${unverifiable.map(a => a.flag).join(', ')}. Refresh after the next evidence run`, 409);

    const ts = new Date(now).toISOString();
    const body = await promotionBody(approvals, user.name, FLAG_EVIDENCE, FLAGS);
    // claimed before GitHub is asked, so a second press can't start a second run; given back when nothing started. KV is not
    // atomic: two presses in the same second both start, and the workflow, one run at a time, refuses the second's flags
    await kv.put(REQUEST_KEY, flags.join(' '), { expirationTtl: REQUEST_TTL_S });
    if (!await publicationCurrent(index, flags)) {
        await kv.delete(REQUEST_KEY).catch(() => {});
        return bad('the evidence publication changed or could not be verified. Refresh before requesting promotion', 409);
    }
    const failed = await startPromotion(token, flags, user.name, body);
    if (failed) {
        // no answer may still mean a started run: that claim stays until it expires
        if (!failed.unsure) await kv.delete(REQUEST_KEY).catch(() => {});
        return bad(failed.error, 502);
    }
    auditAdmin(locals, 'flag-promote', flags.join(' '), true);
    await Promise.all(flags.map((flag) => appendLog(kv, { kind: 'promote', flag, actor: user.user, ts, flags }).catch(() => {})));
    return reply(200, { ok: true, runs: PROMOTE_RUNS, message: `Asked GitHub for one pull request with ${flags.length} ${flags.length === 1 ? 'feature' : 'features'}. It opens in a few minutes, and nothing is public until you merge it.` });
};
