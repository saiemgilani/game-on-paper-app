// Cloudflare Turnstile on the forms a stranger can use to make GoP send mail (/pro/login, the /pricing request form).
// Off until both TURNSTILE_SITE_KEY (the widget) and TURNSTILE_SECRET_KEY (siteverify) are set: then a post without a
// valid token is refused. PURE module: config values are arguments, so vitest runs it directly.

export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** The form field the widget fills. */
export const TURNSTILE_FIELD = 'cf-turnstile-response';

/** On only with both keys: a site key without its secret would show a widget nobody checks. */
export function turnstileOn(siteKey: string | null | undefined, secret: string | null | undefined): boolean {
    return !!(siteKey && secret);
}

/**
 * Check a widget token with siteverify: 'off' unless both keys are set (a secret alone would refuse every post, with
 * no widget on the page to make a token), else true only for a fresh,
 * unspent token whose action and hostname match this form. Fails closed: siteverify down or slow refuses the post,
 * since the point is to stop scripted posts and a failure to check is not a pass.
 */
export async function verifyTurnstile(opts: {
    siteKey: string | null | undefined;
    secret: string | null | undefined;
    token: unknown;
    ip: string | null;
    action: string;
    hostname: string;
    fetchImpl?: typeof fetch;
}): Promise<boolean | 'off'> {
    if (!opts.secret || !turnstileOn(opts.siteKey, opts.secret)) return 'off';
    const token = typeof opts.token === 'string' ? opts.token : '';
    if (!token || token.length > 2048) return false;
    try {
        const r = await (opts.fetchImpl ?? fetch)(SITEVERIFY, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ secret: opts.secret, response: token, ...(opts.ip ? { remoteip: opts.ip } : {}) }),
            signal: AbortSignal.timeout(10_000),
        });
        // an outage is logged apart from a bad token, so a run of refusals can be told from one
        if (!r.ok) { console.warn(`[turnstile] siteverify answered ${r.status}`); return false; }
        const v = await r.json() as { success?: boolean; action?: string; hostname?: string };
        return v.success === true && v.action === opts.action && v.hostname === opts.hostname;
    } catch (e) {
        console.warn(`[turnstile] siteverify unreachable: ${e}`);
        return false;
    }
}
