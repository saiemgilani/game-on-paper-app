// The team's feedback inbox ('feedback-inbox'): what an admin sends from the floating
// button (components/FeedbackButton.astro) and how POST /admin/api/feedback turns it into a
// new post in the #gop-inbox Discord forum (channel 1575249116445810769), through the webhook
// in the DISCORD_INBOX_WEBHOOK_URL secret, which must be a webhook created on the #gop-inbox FORUM channel
// (a webhook on a normal text channel is refused for thread_name; the endpoint then falls back to a plain message). Pure: no I/O, so test/feedback.test.ts pins it.

import { LEAGUES, PREFIXED_LEAGUES } from './league';

/** The report types, each the id of its tag in the #gop-inbox forum. */
export const FEEDBACK_TAGS = {
    bug: '1575249232997261375',
    idea: '1575249236419940454',
    link: '1575249239720591513',
    data: '1575249242828570695',
    question: '1575249245953597481',
} as const;
export type FeedbackType = keyof typeof FEEDBACK_TAGS;

/**
 * Who is sending. The admin session is one shared login with no per-person identity
 * (utils/adminSession.ts), so the sender picks their name in the sheet; an unknown name is
 * refused. ponytail: a fixed list; per-person admin logins would replace it.
 */
export const FEEDBACK_SENDERS = ['Jack', 'Akshay', 'Saiem'] as const;

export const FEEDBACK_LIMITS = {
    /** a forum post's thread_name caps at 100 */
    title: 100,
    /** leaves room for the context block inside a message's 2000 characters */
    message: 1500,
    /** what the button downscales to (<= 1600px), with headroom */
    imageBytes: 4 * 1024 * 1024,
    /** the whole multipart body: the image plus the text fields */
    bodyBytes: 5 * 1024 * 1024,
    /** posts per sender per window */
    perWindow: 10,
    windowS: 600,
} as const;

/**
 * The only URL the endpoint ever posts to is the secret's, and only when it is a Discord
 * webhook: anything else is treated as unconfigured, so a mistyped secret cannot point the
 * Worker at another host. Nothing from the request goes into the URL.
 */
const WEBHOOK_RE = /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d{5,25}\/[\w-]{20,200}$/;
export function webhookUrl(raw: string | undefined | null): string | null {
    const v = (raw ?? '').trim();
    return WEBHOOK_RE.test(v) ? v : null;
}

const IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
export const FEEDBACK_IMAGE_TYPES = Object.keys(IMAGE_EXT);

/**
 * The image's real type from its full format signature, or null: the declared type must match
 * it. ponytail: a signature check, not a decode; Discord only ever shows the file as an image.
 */
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to));
export function sniffImage(b: Uint8Array): string | null {
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'image/png';
    if (b.length >= 6 && (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a')) return 'image/gif';
    if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
    return null;
}

export function imageFilename(type: string): string {
    return `screenshot.${IMAGE_EXT[type] ?? 'bin'}`;
}

/** one line, no control characters, at most `max` characters */
function oneLine(s: string, max: number): string {
    return s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Which league and route a page URL is: the league is its prefix (/nfl, /nba, ...), cfb when unprefixed. */
/** `href` is the parsed URL, re-serialized, so no raw `>` can close the <...> it is posted in. */
export function pageRoute(page: string): { league: string; route: string; href: string } | null {
    let u: URL;
    try { u = new URL(page); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const path = u.pathname.replace(/^\/preview(?=\/|$)/, '') || '/';
    const league = PREFIXED_LEAGUES.find((lg) => path === LEAGUES[lg].urlPrefix || path.startsWith(LEAGUES[lg].urlPrefix + '/')) ?? 'cfb';
    return { league, route: path, href: u.href };
}

export interface FeedbackInput {
    type: FeedbackType;
    title: string;
    message: string;
    sender: string;
    /** how the session was authenticated (locals.adminActor) */
    actor: string;
    page: string;
    viewport: string;
    userAgent: string;
    image?: { type: string } | null;
}

export type ParsedFeedback = Omit<FeedbackInput, 'actor' | 'userAgent' | 'image'>;

/**
 * The text fields of the form, validated; an error string names the first bad one. `sender` is a subscriber's own
 * address (POST /account/feedback): it stands in for the team's `from` field, which is then not read.
 */
export function parseFeedbackFields(get: (k: string) => unknown, sender?: string): ParsedFeedback | string {
    const str = (k: string) => { const v = get(k); return typeof v === 'string' ? v : ''; };
    const type = str('type') as FeedbackType;
    if (!Object.keys(FEEDBACK_TAGS).includes(type)) return `type must be one of ${Object.keys(FEEDBACK_TAGS).join(', ')}`;
    const title = oneLine(str('title'), Infinity);
    if (!title) return 'title is required';
    if (title.length > FEEDBACK_LIMITS.title) return `title must be at most ${FEEDBACK_LIMITS.title} characters`;
    // a browser sends a textarea's line breaks as CRLF, which its maxlength counted as one character
    const message = str('message').replace(/\r\n?/g, '\n').trim();
    if (!message) return 'message is required';
    if (message.length > FEEDBACK_LIMITS.message) return `message must be at most ${FEEDBACK_LIMITS.message} characters`;
    const from = sender ?? str('from');
    if (sender === undefined && !(FEEDBACK_SENDERS as readonly string[]).includes(from)) return `from must be one of ${FEEDBACK_SENDERS.join(', ')}`;
    const page = oneLine(str('page'), 300);
    const viewport = /^\d{2,5}x\d{2,5}$/.test(str('viewport')) ? str('viewport') : '';
    return { type, title, message, sender: from, page, viewport };
}

/**
 * The webhook's payload_json for a new forum post: thread_name is the title, the type's tag is
 * applied, and allowed_mentions parses nothing, so no text in a report can ping anyone
 * (@everyone, a role, a user). The context block rides under the message.
 */
export function discordPayload(f: FeedbackInput, opts: { mode?: 'untagged' | 'plain' } = {}): Record<string, unknown> {
    const where = pageRoute(f.page);
    const context = [
        '**Context**',
        `From: ${f.sender} (${oneLine(f.actor, 40)})`,
        // the retry without applied_tags: the type rides in the text so it is never lost
        opts.mode === 'untagged' ? `Type: ${f.type}` : null,
        // <...> keeps Discord from unfurling the page into an embed
        where ? `Page: <${where.href.slice(0, 400)}>` : null,
        where ? `League: ${where.league}, route: \`${oneLine(where.route, 200)}\`` : null,
        f.viewport ? `Viewport: ${f.viewport}` : null,
        f.userAgent ? `User agent: ${oneLine(f.userAgent, 250)}` : null,
    ].filter(Boolean).join('\n');
    // the context block (at most ~1000 characters) always fits; the message gives way inside
    // the post's 2000 characters
    // plain mode (a webhook not on a forum): no thread, so the title and type head the message
    const head = opts.mode === 'plain' ? `**${oneLine(f.title, FEEDBACK_LIMITS.title)}**\n**Type:** ${f.type}\n\n` : '';
    const room = 2000 - context.length - 2 - head.length;
    const message = head + (f.message.length > room ? `${f.message.slice(0, room - 1)}…` : f.message);
    const payload: Record<string, unknown> = {
        content: `${message}\n\n${context}`,
        allowed_mentions: { parse: [] },
    };
    if (opts.mode !== 'plain') payload.thread_name = oneLine(f.title, FEEDBACK_LIMITS.title);
    if (!opts.mode) payload.applied_tags = [FEEDBACK_TAGS[f.type]];
    if (f.image) payload.attachments = [{ id: 0, filename: imageFilename(f.image.type) }];
    return payload;
}

/** What Discord's JSON error body says: its `code`, `message` and the field paths in `errors`. */
export interface DiscordFailure { code: number | null; message: string; fields: string[] }

/**
 * Reads a Discord error body for logging and mapping. Only these three things leave it: a
 * message has any long token-like run blanked (so a webhook token can't reach a log), and field
 * names are plain identifiers. Never the URL, never the request.
 */
export function discordFailure(raw: string): DiscordFailure {
    let j: any = null;
    try { j = JSON.parse(raw); } catch { /* not JSON: an HTML error page, an empty body */ }
    const fields: string[] = [];
    const walk = (node: any, path: string, depth: number) => {
        if (!node || typeof node !== 'object' || depth > 4 || fields.length >= 8) return;
        if (Array.isArray(node._errors) && path) fields.push(path);
        for (const [k, v] of Object.entries(node)) {
            if (k !== '_errors' && /^\w{1,40}$/.test(k)) walk(v, path ? `${path}.${k}` : k, depth + 1);
        }
    };
    walk(j?.errors, '', 0);
    return {
        code: typeof j?.code === 'number' ? j.code : null,
        message: typeof j?.message === 'string' ? j.message.replace(/https?:\/\/\S+/gi, '…').replace(/[\w-]{20,}/g, '…').slice(0, 150) : '',
        fields,
    };
}

/** Discord says the webhook's channel is not a forum (220003): a thread_name can't be used there. */
export const notForum = (f: DiscordFailure) => f.code === 220003;

/** Discord refused the post over its applied tags: the one case worth a retry without them. */
export const tagsRejected = (f: DiscordFailure) => f.fields.some((p) => p === 'applied_tags' || p.startsWith('applied_tags.'));

/**
 * A short, specific line for the admin when the code is one we know, else null (the caller falls
 * back to the generic text). Codes are from Discord's JSON error code reference.
 */
export function feedbackErrorFor(f: DiscordFailure): string | null {
    switch (f.code) {
        case 10015: return 'Discord says that webhook no longer exists. Make a new one in #gop-inbox and update DISCORD_INBOX_WEBHOOK_URL.';
        case 50027: return 'Discord rejected the webhook token. Re-copy the full webhook URL into DISCORD_INBOX_WEBHOOK_URL.';
        case 220004: return 'That webhook is a service or follower webhook, which forums refuse. Make a plain webhook in the #gop-inbox forum.';
        case 220003: return "That webhook isn't on a forum channel. DISCORD_INBOX_WEBHOOK_URL must be a webhook made in the #gop-inbox forum.";
        case 220001: return 'Discord refused the post title (thread_name).';
        case 220002: return 'Discord refused the post: it named both a thread title and a thread id.';
        case 40067: return 'The #gop-inbox forum needs a tag and Discord refused ours. Check the tag ids in FEEDBACK_TAGS.';
        case 40005: return 'Discord says the report or its image is too large.';
        case 50006: return 'Discord refused an empty message.';
        case 50035:
            if (tagsRejected(f)) return "Discord doesn't recognise the report's tag (applied_tags). Check the tag ids in FEEDBACK_TAGS.";
            if (f.fields.some((p) => p.startsWith('thread_name'))) return 'Discord refused the post title (thread_name).';
            if (f.fields.some((p) => p.startsWith('content'))) return 'Discord refused the message text (content).';
            return null;
        default: return null;
    }
}

/** the KV key counting a sender's posts in the current window */
export function rateKey(sender: string, nowS: number): string {
    return `feedback-rate:${sender}:${Math.floor(nowS / FEEDBACK_LIMITS.windowS)}`;
}

/** The whole body, or null as soon as it passes `max` bytes (the rest is never read). */
export async function readCapped(stream: ReadableStream<Uint8Array>, max: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> {
    const reader = stream.getReader();
    // an abort cancels the read (the caller checks signal.aborted: what arrived is not the whole body)
    signal?.addEventListener('abort', () => { reader.cancel().catch(() => {}); }, { once: true });
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) { await reader.cancel().catch(() => {}); return null; }
        chunks.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.byteLength; }
    return out;
}

/**
 * `request` with its body read into memory, for a route that then calls .formData() or .json() as before; null when
 * the body passes `max` bytes (a declared Content-Length over it is refused unread, and a chunked body stops being
 * read at `max`). Throws if the upload breaks off. Lane G12 (ACC-2026-0183): every write route caps its body.
 */
export async function capRequest(request: Request, max: number): Promise<Request | null> {
    if (Number(request.headers.get('content-length') ?? 0) > max) return null;
    if (!request.body) return request;
    const raw = await readCapped(request.body, max);
    return raw && new Request(request.url, { method: request.method, headers: request.headers, body: raw });
}

/** The 413 a capped route answers with. */
export const tooLarge = () => new Response('Payload Too Large', { status: 413, headers: { 'Cache-Control': 'no-store' } });

/** The 400 a capped route answers when the upload broke off mid-read: never act on part of a request. */
export const brokenUpload = () => Response.json({ ok: false, error: 'the request body broke off' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });

/**
 * The rate-limit key for a client address: an IPv6 address by its /64 (one subscriber holds a whole /64, so a key per
 * address would give every post a fresh budget); IPv4, an IPv4-mapped address or anything unparsable as is.
 */
export function ipRateKey(ip: string): string {
    if (!ip.includes(':') || ip.includes('.') || ip.split('::').length > 2) return ip;
    const [h, t = ''] = ip.toLowerCase().split('::');
    const head = h ? h.split(':') : [];
    const tail = t ? t.split(':') : [];
    const groups = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
    if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip;
    return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}
