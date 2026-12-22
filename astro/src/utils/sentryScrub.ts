/**
 * PII and secret scrubbing for every Sentry error, breadcrumb and span the Worker sends.
 *
 * `dataCollection` (utils/sentry.ts) already stops the SDK from attaching IPs, cookies,
 * headers, bodies and query strings; this is the second layer, for what leaks in through
 * error messages, breadcrumbs (a fetch breadcrumb records its URL: the Discord webhook's
 * token is in its path), URLs, span names and extra context. Pure (no Sentry import) so
 * vitest exercises it; it errs toward over-scrubbing. Ported from sportsdataverse-web
 * lib/sentryScrub.ts (#148); python/sentry_scrub.py applies the same rules to the API.
 */

export const FILTERED = "[Filtered]";

// Object keys whose value is dropped wholesale, wherever they appear. Tested
// against the whole key and its last dot-separated segment, so OpenTelemetry-style
// span attributes (`http.request.header.authorization`, `user.email`) match too.
const SENSITIVE_KEY =
  /^(?:authorization|proxy-authorization|cookie|cookies|set-cookie|x-api-key|x-gop-key|x-gop-origin|x-gop-client-ip|x-gop-client-net|api[-_]?key|apikey|[a-z_-]*token|[a-z_-]*secret|password|passwd|email|e-mail|ip_address|ip|client\.address|x-forwarded-for|x-real-ip|forwarded|cf-connecting-ip|true-client-ip|cf-ip[a-z-]+)$/i;

function isSensitiveKey(key: string): boolean {
  if (SENSITIVE_KEY.test(key)) return true;
  const dot = key.lastIndexOf(".");
  return dot >= 0 && SENSITIVE_KEY.test(key.slice(dot + 1));
}

// Strings longer than this are truncated before scrubbing, which bounds the
// regex cost on an oversized `extra`/`contexts` blob.
const MAX_STRING = 10_000;

// [pattern, replacement] pairs applied to every string, in order.
const SECRET_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // credentials in a URL: scheme://user:pass@host (e.g. a MongoDB URI). The lookbehind
  // starts a scheme only at the start of a run and the runs are bounded, keeping the scan linear.
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@:]{1,256}:[^\s/@]{1,256}@/gi, `$1${FILTERED}@`],
  // query/fragment parameters that carry secrets or identity (OAuth code/state too),
  // including the first parameter of a bare query string (`code=…&state=…`).
  // Name runs are bounded so a long word run cannot make the scan quadratic.
  [/((?:^|[?&#])[\w.-]{0,64}?(?:key|token|secret|password|passwd|code|state|email|signature|sig|session)[\w.-]{0,64}=)[^&#\s"'<>]*/gi, `$1${FILTERED}`],
  // short parameters that carry a person or a signed token (/api/join/confirm?t=, ?login=, ?q=)
  [/((?:^|[?&#])(?:t|q|query|search|login|user|username|name|address)=)[^&#\s"'<>]*/gi, `$1${FILTERED}`],
  // credential assignments in free text (a logged "token=abc123", "api_key=…", "db_password=…", 'secret="a b"'): the
  // query-parameter rule above only fires after ^ ? & #. Credential names only, so status_code=, game_id= and cache keys
  // survive. The lookbehind starts a name only at the beginning of a run, so the name run needs no bound and the scan
  // stays linear. A quoted value is filtered whole, up to 256 characters.
  [/((?<![\w.-])[\w.-]*?(?:token|secret|password|passwd|passphrase|credentials?|signature|api[-_]?key|access[-_]?key|private[-_]?key|auth(?:orization)?[-_]?code|oauth[-_]?state|session)(?:[-_]?(?:key|hash|id|value))?=)(?:"[^"\n]{0,256}"|'[^'\n]{0,256}'|["']?[^&#\s"'<>,;]*)/gi, `$1${FILTERED}`],
  // Authorization header values
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${FILTERED}`],
  // a Discord webhook's token is the last segment of its URL (DISCORD_INBOX_WEBHOOK_URL, the alert hook)
  [/(\/api\/webhooks\/\d+\/)[\w-]+/gi, `$1${FILTERED}`],
  // a Web Push endpoint is a capability URL: its path is the subscription ('web-push', utils/webPush.ts PUSH_HOSTS)
  [/(\bhttps:\/\/(?:[\w-]{1,63}\.){0,4}(?:fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))\/[^\s"'<>]*/gi, `$1/${FILTERED}`],
  // a Stripe customer id in a fetch URL (/v1/customers/cus_…, ?customer=cus_…): it names a paying person
  [/\bcus_[A-Za-z0-9]{6,}/g, `cus_${FILTERED}`],
  // Game on Paper's own cookies (gop_admin, gop_preview, gop_pro, __Host-gop_pro_auth) in a raw header string
  [/((?:__Host-|__Secure-)?gop_[\w-]*=)[^;\s&"'<>]+/g, `$1${FILTERED}`],
  // a magic-link token as a KV key (resources/pro.ts `pro:tok:<hex>`)
  [/(\btok:)[0-9a-f]{16,}/gi, `$1${FILTERED}`],
  // Stripe secret, restricted and webhook-signing keys
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|\bwhsec_[A-Za-z0-9]{10,}/g, FILTERED],
  // SportsDataverse API keys (sdv_ + token_urlsafe(32)) and checkout tokens
  [/\bsdv_[A-Za-z0-9_-]{32,}/g, FILTERED],
  [/\bck_[A-Za-z0-9_-]{24,}/g, FILTERED],
  // GitHub, Resend and Supabase/JWT-style tokens
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, FILTERED],
  [/\bre_[A-Za-z0-9_]{20,}/g, FILTERED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, FILTERED],
  // SDV account owner ids (gh:<login>, email:<address>, google:<id>, stripe:<customer>) in a log line or an
  // owner-scoped path, the colon plain or URL-encoded
  [/(?<!\w)(?:gh|email|google|stripe)(?::|%3A)[^\s/?#&"'<>,;)]+/gi, FILTERED],
];

// email addresses, plain or URL-encoded (%40). The lookbehind makes a match start
// only at the beginning of a run, which keeps the scan linear.
const EMAIL_RULE: readonly [RegExp, string] = [/(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+(?:@|%40)[A-Z0-9.-]+\.[A-Z]{2,}/gi, FILTERED];

function truncate(value: string): string {
  if (value.length <= MAX_STRING) return value;
  // Cut back to the last delimiter so no secret is left half-matched (and so unscrubbed). A backward scan: an
  // anchored `[^…]*$` regex retries from every start and goes quadratic on a long run that ends in a delimiter.
  const head = value.slice(0, MAX_STRING);
  let cut = head.length;
  while (cut > 0 && !/[\s"'<>,;&?#=/]/.test(head[cut - 1])) cut--;
  return `${head.slice(0, cut)}…[truncated]`;
}

function applyRules(value: string, rules: ReadonlyArray<readonly [RegExp, string]>): string {
  let out = value;
  for (const [pattern, replacement] of rules) out = out.replace(pattern, replacement);
  return out;
}

// IPv4 literals in free text (a logged client address). ponytail: IPv6 is not matched; add if a log line carries one.
const IPV4_RULE: readonly [RegExp, string] = [/(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?!\w|\.\d)/g, FILTERED];

export function scrubString(value: string): string {
  return applyRules(applyRules(truncate(value), SECRET_RULES), [EMAIL_RULE, IPV4_RULE]);
}

/**
 * A stack-frame file location: query and fragment dropped (the browser SDK uses
 * `location.href` as the filename of a frameless error), every rule but the email
 * one applied, so package paths like `.pnpm/astro@7.4.4/` survive for source maps and grouping.
 */
function scrubFrameLocation(value: string): string {
  return applyRules(truncate(value).replace(/[?#].*$/s, ""), SECRET_RULES);
}

const MAX_DEPTH = 12;

function scrubFrame(frame: Record<string, unknown>, depth: number, ancestors: WeakSet<object>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(frame)) {
    if (typeof v === "string" && (k === "filename" || k === "abs_path")) out[k] = scrubFrameLocation(v);
    else if (typeof v === "string" && (k === "module" || k === "function")) out[k] = applyRules(truncate(v), SECRET_RULES);
    else if (isSensitiveKey(k)) out[k] = FILTERED;
    else out[k] = scrubValue(v, depth + 1, ancestors);
  }
  return out;
}

/** Returns a scrubbed copy of `value`: sensitive keys dropped, every string rewritten. */
export function scrubValue<T>(value: T, depth = 0, ancestors: WeakSet<object> = new WeakSet(), key = ""): T {
  if (typeof value === "string") return scrubString(value) as T;
  if (value === null || typeof value !== "object") return value;
  // `ancestors` holds only the objects on the current path: a cycle is cut, while
  // an object referenced twice (not a cycle) is scrubbed both times.
  if (depth > MAX_DEPTH || ancestors.has(value)) return FILTERED as T;
  ancestors.add(value);
  let out: unknown;
  if (Array.isArray(value)) {
    out =
      key === "frames"
        ? value.map((f) => (f && typeof f === "object" && !Array.isArray(f) ? scrubFrame(f as Record<string, unknown>, depth + 1, ancestors) : scrubValue(f, depth + 1, ancestors)))
        : value.map((v) => scrubValue(v, depth + 1, ancestors));
  } else {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      obj[k] = isSensitiveKey(k) ? FILTERED : scrubValue(v, depth + 1, ancestors, k);
    }
    out = obj;
  }
  ancestors.delete(value);
  return out as T;
}

type EventShape = { user?: unknown; request?: unknown; sdkProcessingMetadata?: unknown; [key: string]: unknown };

/** `beforeSend` hook. Structural type so this file needs no Sentry import; the SDK's ErrorEvent satisfies it. */
export function scrubEvent<E extends object>(event: E): E {
  // sdkProcessingMetadata holds live SDK objects (scopes) and is never sent: pass it through untouched.
  const { sdkProcessingMetadata, ...rest } = event as EventShape;
  const scrubbed = scrubValue(rest) as EventShape;
  // The site never identifies users to Sentry; drop whatever an integration attached.
  delete scrubbed.user;
  // The SDK fills this with a route template or a pathname; drop a query if one slips in.
  if (typeof scrubbed.transaction === "string") scrubbed.transaction = scrubSpanName(scrubbed.transaction);
  if (sdkProcessingMetadata !== undefined) scrubbed.sdkProcessingMetadata = sdkProcessingMetadata;
  const request = scrubbed.request as { cookies?: unknown; data?: unknown; query_string?: unknown } | undefined;
  if (request) {
    delete request.cookies;
    delete request.data;
    delete request.query_string;
  }
  return scrubbed as E;
}

/** A span or transaction name, or a URL attribute: query and fragment dropped, then scrubbed. */
export function scrubSpanName(value: string): string {
  return scrubString(value.replace(/[?#].*$/s, ""));
}

// Span attributes that hold a path or URL (http.target can be the raw request URL).
const QUERY_ATTRIBUTES = new Set(["url.query", "url.fragment", "http.query", "http.fragment"]);
const URL_ATTRIBUTES = new Set(["http.target", "http.url", "url.full", "url.path", "sentry.segment.name"]);

/**
 * `beforeSendSpan` hook (v11 streams spans by default, so `beforeSendTransaction`
 * never runs). It must return a span, so it rewrites the name and attributes. The Worker
 * sends no spans unless SENTRY_TRACES_SAMPLE_RATE is set; this keeps them clean if it is.
 */
export function scrubSpan<S extends { name: string; attributes?: unknown; links?: unknown }>(span: S): S {
  const attributes = scrubValue(span.attributes);
  if (attributes && typeof attributes === "object") {
    const attrs = attributes as Record<string, unknown>;
    for (const [k, v] of Object.entries(attrs)) {
      if (QUERY_ATTRIBUTES.has(k)) attrs[k] = FILTERED;
      else if (URL_ATTRIBUTES.has(k) && typeof v === "string") attrs[k] = scrubSpanName(v);
    }
  }
  return {
    ...span,
    name: scrubSpanName(span.name),
    attributes,
    ...(span.links === undefined ? {} : { links: scrubValue(span.links) }),
  };
}
