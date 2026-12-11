// Read-only audit for the +tag change to normalizeEmail (src/utils/pro.ts): which SESSION KV rows are keyed by an
// address the app no longer produces (one with a +tag, or upper case), and whether that address's canonical form
// already has rows of its own (a collision a person must settle by hand). It reads a key list; it writes nothing.
//
//   npx wrangler kv key list --binding SESSION --remote > /tmp/session-keys.json
//   (wrangler.jsonc names no account_id: a login that sees more than one Cloudflare account lists nothing without
//   CLOUDFLARE_ACCOUNT_ID set to the Game on Paper account's id.)
//   node scripts/email-tag-audit.mjs /tmp/session-keys.json            # or: ... | node scripts/email-tag-audit.mjs -
//
// Prints a JSON report: { scanned, stale: [{ address, canonical, keys, canonicalKeys }], collisions, contested }:
// contested lists canonical addresses with rows of their own or more than one stale form. Exit 0 when
// nothing is stale, 1 when something is. Addresses are printed: keep the report out of the repo and out of chat.
// Not covered here, and why each stale address should be moved with the /account email-change flow
// (resources/account.ts moveAccount) rather than by renaming keys: the R2 quota counters (keyed by a hash of the
// address) and Stripe subscriptions whose gop_email metadata holds the tagged form (subscriptionsFor searches that
// field exactly, so it would not find them under the canonical address). moveAccount rewrites both.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const isEmail = (e) => e.length <= 254 && /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+$/.test(e);

/** The same rule as normalizeEmail in src/utils/pro.ts (test/emailTagAudit.test.ts holds them together). */
export function canonical(raw) {
    const email = String(raw ?? '').trim().toLowerCase();
    if (!isEmail(email)) return email;
    const at = email.indexOf('@');
    const local = email.slice(0, at);
    return `${local.split('+', 1)[0] || local}${email.slice(at)}`;
}

/**
 * The address a key names, or null. Every email-keyed row is `<a>:<b>:<address>[:<suffix>]` (pro:ent:, plus:teams:,
 * bill:subs:, pro:chgn:, ...): the two-segment prefix is dropped and the address runs to the first `:` after its `@`
 * (a domain holds no `:`), so a `:` inside the local part, which isEmail allows, stays in the address.
 */
export function keyAddress(key) {
    const m = /^[a-z]+:[a-z]+:(.+)$/.exec(String(key));
    if (!m || !m[1].includes('@')) return null;
    const rest = m[1], at = rest.indexOf('@'), end = rest.indexOf(':', at);
    return end < 0 ? rest : rest.slice(0, end);
}

export function audit(names) {
    const byAddress = new Map();
    for (const n of names) {
        const a = keyAddress(n);
        if (a === null) continue;
        if (!byAddress.has(a)) byAddress.set(a, []);
        byAddress.get(a).push(n);
    }
    const stale = [];
    for (const [address, keys] of byAddress) {
        const c = canonical(address);
        if (c === address) continue;
        stale.push({ address, canonical: c, keys: keys.sort(), canonicalKeys: (byAddress.get(c) ?? []).sort() });
    }
    stale.sort((x, y) => x.address.localeCompare(y.address));
    // a destination is contested when the canonical address has rows of its own, or two stale forms map onto it
    const perDest = new Map();
    for (const s of stale) perDest.set(s.canonical, (perDest.get(s.canonical) ?? 0) + 1);
    const contested = [...perDest].filter(([c, n]) => n > 1 || (byAddress.get(c) ?? []).length).map(([c]) => c).sort();
    return { scanned: names.length, stale, collisions: contested.length, contested };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const src = process.argv[2];
    if (!src) { console.error('usage: node scripts/email-tag-audit.mjs <wrangler kv key list JSON file | ->'); process.exit(2); }
    const list = JSON.parse(readFileSync(src === '-' ? 0 : src, 'utf8'));
    if (!Array.isArray(list)) { console.error('expected the JSON array `wrangler kv key list` prints'); process.exit(2); }
    const report = audit(list.map((k) => (typeof k === 'string' ? k : k?.name)).filter((n) => typeof n === 'string'));
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.stale.length ? 1 : 0);
}
