// Sign in with Google for Pro/Plus (launch lane G3): OAuth 2.0 authorization code + PKCE, run
// entirely in the Worker (no Google script on the page). /pro/google starts it, /pro/google/callback
// trades the code for an ID token, checks it here, and then signs the viewer in exactly as the
// magic link does: the same gop_pro cookie, and only for an address that already has an entitlement.
//
// The checks follow sdv-db's google_email (python/src/sdv_db/api/password_routes.py): Google's RS256 signature
// against its published keys, `iss` Google's, `aud` our client id, unexpired (60 s skew), and
// `email_verified` true. On top of that, the address must be one the Google account proves today:
// a Gmail address, or a Workspace account whose hosted domain (`hd`) is the address's domain.
// `email_verified` alone only says Google checked the address once: someone who left a school
// keeps a personal Google account on its address. Anyone refused here still has the magic link.

import { isEmail, normalizeEmail } from './pro';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const GMAIL = new Set(['gmail.com', 'googlemail.com']);
const SKEW_S = 60;
/** A stalled Google is a failed sign-in, answered promptly, not a request left hanging. */
const GOOGLE_FETCH_TIMEOUT_MS = 5_000;

/** The short-lived cookie holding one sign-in attempt's state, PKCE verifier and nonce, named for
 * that attempt (`__Host-gop_pro_g_<first 12 chars of its state>`), so two tabs signing in at once
 * keep two cookies and both finish. __Host-: no subdomain can set it, so a state that matches it was
 * minted by this site for this browser.
 * ponytail: an abandoned attempt's cookie lives out its 10 minutes; dozens of abandoned starts in that
 * window would bloat this browser's Cookie header. Cap the count at /pro/google if that ever shows up. */
export const GOOGLE_FLOW_COOKIE = '__Host-gop_pro_g';
const STATE_RE = /^[A-Za-z0-9_-]{43}$/;
export const flowCookieName = (state: string): string => `${GOOGLE_FLOW_COOKIE}_${state.slice(0, 12)}`;
export const isFlowState = (state: string | null): state is string => STATE_RE.test(state ?? '');
export const GOOGLE_FLOW_TTL_S = 600;
export const GOOGLE_CALLBACK_PATH = '/pro/google/callback';
/** The one origin whose callback is registered on the OAuth client. Anywhere else (a workers.dev or
 * preview host, astro dev) Google would stop on redirect_uri_mismatch, so Google sign-in is offered
 * only here; www redirects to it at the edge. */
export const GOOGLE_ORIGIN = 'https://gameonpaper.com';

const b64url = (bytes: Uint8Array): string =>
    btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = (): string => b64url(crypto.getRandomValues(new Uint8Array(32)));

function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
    const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
    return new Uint8Array([...atob(pad)].map((c) => c.charCodeAt(0)));
}

export interface GoogleFlow { state: string; verifier: string; nonce: string }

/** A fresh attempt: its cookie value and the URL that sends the browser to Google. */
export async function startGoogleFlow(clientId: string, origin: string): Promise<{ flow: GoogleFlow; cookie: string; url: string }> {
    const flow = { state: randomToken(), verifier: randomToken(), nonce: randomToken() };
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(flow.verifier))));
    const url = new URL(GOOGLE_AUTH_URL);
    for (const [k, v] of Object.entries({
        client_id: clientId, redirect_uri: origin + GOOGLE_CALLBACK_PATH, response_type: 'code', scope: 'openid email',
        state: flow.state, nonce: flow.nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
    })) url.searchParams.set(k, v);
    return { flow, cookie: `${flow.state}.${flow.verifier}.${flow.nonce}`, url: url.href };
}

/** The attempt stored in the cookie, or null for anything malformed. */
export function parseGoogleFlow(cookie: string | null): GoogleFlow | null {
    const parts = (cookie ?? '').split('.');
    if (parts.length !== 3 || !parts.every((p) => STATE_RE.test(p))) return null;
    return { state: parts[0], verifier: parts[1], nonce: parts[2] };
}

export function flowCookieHeader(state: string, value: string, maxAgeS: number): string {
    // Lax: Google's redirect back is a cross-site top-level GET, which Lax still sends
    return `${flowCookieName(state)}=${value}; Path=/; Max-Age=${maxAgeS}; HttpOnly; Secure; SameSite=Lax`;
}

type Jwk = JsonWebKey & { kid?: string };
export type GoogleKeys = (kid: string) => Promise<Jwk | null>;

// Google's signing keys, cached per isolate for an hour; a kid we don't hold refetches once.
let cached: { at: number; keys: Jwk[] } | null = null;
export const googleKeys: GoogleKeys = async (kid) => {
    const find = () => cached?.keys.find((k) => k.kid === kid) ?? null;
    if (cached && Date.now() - cached.at < 3_600_000 && find()) return find();
    const res = await fetch(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(GOOGLE_FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`google certs ${res.status}`);
    cached = { at: Date.now(), keys: ((await res.json()) as { keys?: Jwk[] }).keys ?? [] };
    return find();
};

export type GoogleTokenError = 'invalid' | 'unverified';

/**
 * The address a Google ID token proves, or why not: 'invalid' (not a token Google signed for us,
 * now, for this attempt) or 'unverified' (Google's, but it does not prove the address).
 */
export async function verifyGoogleIdToken(
    idToken: string, clientId: string, nonce: string,
    { keys = googleKeys, nowS = Math.floor(Date.now() / 1000) }: { keys?: GoogleKeys; nowS?: number } = {},
): Promise<{ email: string } | { error: GoogleTokenError }> {
    const invalid = { error: 'invalid' as const };
    const parts = idToken.split('.');
    if (parts.length !== 3 || !clientId) return invalid;
    let header: { alg?: string; kid?: string };
    let claims: Record<string, unknown>;
    try {
        header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
        claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
    } catch { return invalid; }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return invalid;
    const jwk = await keys(header.kid);
    if (!jwk) return invalid;
    let ok = false;
    try {
        const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
        ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    } catch { return invalid; }
    if (!ok) return invalid;
    const { iss, aud, exp, iat } = claims;
    if (typeof iss !== 'string' || !GOOGLE_ISSUERS.includes(iss)) return invalid;
    if (aud !== clientId) return invalid;  // Google issues a single string audience
    if (typeof exp !== 'number' || exp + SKEW_S < nowS) return invalid;
    if (typeof iat !== 'number' || iat - SKEW_S > nowS) return invalid;
    if (claims.nonce !== nonce) return invalid;
    const raw = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    const email = normalizeEmail(raw);
    // a +tag would prove the untagged owner, which is another mailbox wherever "+" is literal (as sdv-db refuses it)
    if (claims.email_verified !== true || !isEmail(email) || email !== raw) return { error: 'unverified' };
    const domain = email.split('@')[1];
    const hd = typeof claims.hd === 'string' ? claims.hd.toLowerCase() : '';
    if (!GMAIL.has(domain) && hd !== domain) return { error: 'unverified' };
    return { email };
}

/** Trade the callback's code for its ID token (null on any failure). */
export async function exchangeGoogleCode(code: string, verifier: string, clientId: string, clientSecret: string, origin: string): Promise<string | null> {
    try {
        const res = await fetch(GOOGLE_TOKEN_URL, {
            method: 'POST',
            signal: AbortSignal.timeout(GOOGLE_FETCH_TIMEOUT_MS),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                code, code_verifier: verifier, client_id: clientId, client_secret: clientSecret,
                redirect_uri: origin + GOOGLE_CALLBACK_PATH, grant_type: 'authorization_code',
            }),
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { id_token?: unknown };
        return typeof body.id_token === 'string' ? body.id_token : null;
    } catch { return null; }
}
