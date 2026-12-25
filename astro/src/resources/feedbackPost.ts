import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import {
    discordFailure, discordPayload, feedbackErrorFor, FEEDBACK_IMAGE_TYPES, FEEDBACK_LIMITS, imageFilename, pageRoute, parseFeedbackFields,
    notForum, rateKey, readCapped, sniffImage, tagsRejected, type DiscordFailure, type FeedbackInput,
} from '../utils/feedback';
import { recordReport } from '../utils/feedbackTracker';

/** Who is posting, decided by the route before this runs. */
export interface FeedbackPoster {
    /** a subscriber's own address (POST /account/feedback); absent: the team's `from` field picks the name */
    sender?: string;
    /** how the session was authenticated (Discord's "From: x (actor)") */
    actor: string;
    /** the name the feedback tracker keeps (default: the sender); a subscriber is filed as "Customer", their address stays in Discord */
    trackerSender?: string;
    /** one call per refusal past the route's own checks (ok false) and one per post Discord took (ok true) */
    audit: (detail: string, ok: boolean) => void;
}

/**
 * The shared half of the feedback routes: the multipart report as a new post in the #gop-inbox forum, past the
 * route's session, Origin and flag checks. `hook` is the checked DISCORD_INBOX_WEBHOOK_URL (utils/feedback.ts webhookUrl).
 * The webhook URL is never logged or echoed; plain fetch on purpose (wrappedFetch/timedFetch log or record the URL).
 * A report Discord took is also written to the feedback tracker (/admin?tab=feedback), keyed by its thread id:
 * fail-open, the Discord post is what counts.
 */
export async function postFeedback(
    request: Request, locals: App.Locals, hook: string, who: FeedbackPoster,
): Promise<Response> {
    const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
    const bad = (error: string, detail: string, status = 400) => { who.audit(`${detail} (rejected: ${error})`, false); return reply(status, { ok: false, error }); };
    const origin = new URL(request.url).origin;

    const contentType = request.headers.get('content-type') ?? '';
    if (!/^multipart\/form-data\b/i.test(contentType)) {
        return bad('content-type must be multipart/form-data', 'non-multipart body', 415);
    }
    // the real byte count, not the declared one: a missing or understated content-length must not
    // get a larger body buffered and parsed
    let raw: Uint8Array<ArrayBuffer> | null;
    try {
        raw = request.body ? await readCapped(request.body, FEEDBACK_LIMITS.bodyBytes) : new Uint8Array(0);
    } catch {
        // the upload broke off mid-stream
        return bad('the report did not arrive in full: try again', 'unreadable body');
    }
    if (raw === null) return bad('the report is too large', 'oversized body', 413);
    let form: FormData;
    try { form = await new Response(raw, { headers: { 'content-type': contentType } }).formData(); } catch { return bad('unreadable form', 'unreadable form'); }

    const fields = parseFeedbackFields((k) => form.get(k), who.sender);
    if (typeof fields === 'string') return bad(fields, 'invalid fields');
    // only a page on this site goes into the post: a forged report can't plant another site's link as its context
    if (pageRoute(fields.page)?.href.startsWith(origin + '/') !== true) fields.page = '';
    // a subscriber's page goes without its query and fragment: a fresh /pro/auth?t= sign-in link is a live token, and
    // nothing in a subscriber's URL beyond the path is needed to find the page
    else if (who.sender !== undefined) { const u = new URL(fields.page); fields.page = u.origin + u.pathname; }
    const detail = `${fields.sender} ${fields.type}: ${fields.title.slice(0, 80)}`;

    let image: { type: string; buf: ArrayBuffer } | null = null;
    const file = form.get('image');
    if (file instanceof File && file.size > 0) {
        if (file.size > FEEDBACK_LIMITS.imageBytes) return bad('the image must be at most 4 MB', detail, 413);
        const buf = await file.arrayBuffer();
        const sniffed = sniffImage(new Uint8Array(buf));
        if (!FEEDBACK_IMAGE_TYPES.includes(file.type) || sniffed !== file.type) {
            return bad('the image must be a JPEG, PNG, WebP or GIF', detail, 415);
        }
        image = { type: sniffed, buf };
    }

    // ponytail: a fixed-window counter in KV, read then written and eventually consistent across
    // colos, so concurrent posts or a burst across a window edge can pass a few extra. Durable
    // Objects if that ever matters. Fail-open: a KV outage must not stop a report.
    const key = rateKey(fields.sender, Math.floor(Date.now() / 1000));
    try {
        const used = Number(await env.ESPN_API_CACHE.get(key)) || 0;
        if (used >= FEEDBACK_LIMITS.perWindow) {
            return bad(`at most ${FEEDBACK_LIMITS.perWindow} reports per ${FEEDBACK_LIMITS.windowS / 60} minutes`, detail, 429);
        }
        await env.ESPN_API_CACHE.put(key, String(used + 1), { expirationTtl: FEEDBACK_LIMITS.windowS * 2 });
    } catch (e: any) {
        console.error(`feedback: rate counter unavailable (${e?.name ?? 'error'}), sending anyway`);
    }

    const input = { ...fields, actor: who.actor, userAgent: request.headers.get('user-agent') ?? '', image };
    const { status, why, mode, threadId } = await sendReport(hook, input, image?.buf);
    if (status < 200 || status >= 300) {
        who.audit(`${detail} (discord ${status || 'unreachable'}${why?.code ? ` code ${why.code}` : ''})`, false);
        // no response at all (a timeout) may still have posted: say so, rather than invite a blind resend
        // (a subscriber never sees the channel's name: the team's #gop-inbox is theirs to check)
        if (who.sender !== undefined) {
            return reply(502, { ok: false, error: status
                ? 'The report was not sent. Try again in a minute.'
                : 'The report may not have arrived. Wait a minute before sending it again.' });
        }
        return reply(502, { ok: false, error: status
            ? (why && feedbackErrorFor(why)) ?? `Discord didn't take the report (${status}${why?.code ? `, code ${why.code}` : ''}). Try again in a minute.`
            : "Discord didn't answer. Check #gop-inbox before sending again: the report may have posted." });
    }
    who.audit(mode ? `${detail} (sent ${mode})` : detail, true);
    await trackReport(locals, threadId, { ...fields, sender: who.trackerSender ?? fields.sender, actor: who.actor });
    return reply(200, { ok: true });
}

export interface SentReport {
    /** Discord's status, 0 when it did not answer */
    status: number;
    /** Discord's own reason when it refused */
    why: DiscordFailure | null;
    /** the retry that got through (or was tried last), if any */
    mode?: 'untagged' | 'plain';
    /** the new post's id, for the tracker */
    threadId?: string;
}

/** One report as a post in the forum behind `hook`, with the two retries for a setup mismatch. Never throws. */
export async function sendReport(hook: string, input: FeedbackInput, imageBuf?: ArrayBuffer): Promise<SentReport> {
    // one attempt at the webhook: the status (0 = no answer) and, when refused, Discord's own reason
    const send = async (mode?: 'untagged' | 'plain') => {
        const body = new FormData();
        body.append('payload_json', JSON.stringify(discordPayload(input, { mode })));
        if (input.image && imageBuf) body.append('files[0]', new Blob([imageBuf], { type: input.image.type }), imageFilename(input.image.type));
        try {
            const res = await fetch(`${hook}?wait=true`, { method: 'POST', body, signal: AbortSignal.timeout(15000) });
            if (res.ok) return { status: res.status, why: null, msg: await res.json().catch(() => null) as { id?: string; channel_id?: string } | null };
            const why = discordFailure(await res.text().catch(() => ''));
            // Discord's code, message and field names only: never the URL or the report
            console.error(`feedback: Discord webhook answered ${res.status} code=${why.code ?? 'none'} message="${why.message}" fields=[${why.fields.join(',')}]`);
            return { status: res.status, why, msg: null };
        } catch (e: any) {
            // the name only: a fetch error's message can carry the URL
            console.error(`feedback: Discord webhook unreachable (${e?.name ?? 'error'})`);
            return { status: 0, why: null, msg: null };
        }
    };
    let { status, why, msg } = await send();
    // a report is never lost to a setup mismatch: a tag Discord won't take is retried without applied_tags (the
    // type in the text); a webhook that is not on a forum is retried as a plain message (title and type in bold)
    let mode: 'untagged' | 'plain' | undefined;
    if (status === 400 && why !== null && tagsRejected(why)) { mode = 'untagged'; ({ status, why, msg } = await send(mode)); }
    if (status === 400 && why !== null && notForum(why)) { mode = 'plain'; ({ status, why, msg } = await send(mode)); }
    if (mode && status >= 200 && status < 300) {
        console.error(mode === 'plain'
            ? 'feedback: webhook is not on a forum channel; posted as a plain message'
            : 'feedback: sent without applied_tags (Discord rejected the tag)');
    }
    // a forum post's thread id is its channel_id; a plain message (no forum) has only its own id
    return { status, why, mode, threadId: mode === 'plain' ? msg?.id : msg?.channel_id ?? msg?.id };
}

/**
 * The tracker entry (and its Data API copy) after the reply: Discord has the report, so the sender never waits on it.
 * Fail-open either way; awaited only where there is no waitUntil (tests).
 */
export async function trackReport(locals: App.Locals, threadId: string | undefined, report: Parameters<typeof recordReport>[3]): Promise<void> {
    const recorded = recordReport((env as { GOP_ADMIN?: KVNamespace }).GOP_ADMIN, getSecret('SDV_ADMIN_TOKEN'), String(threadId ?? ''), report);
    const waitUntil = (locals as any).cfContext?.waitUntil;
    if (typeof waitUntil === 'function') waitUntil.call((locals as any).cfContext, recorded);
    else await recorded;
}
