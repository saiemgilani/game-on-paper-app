// Read-only audit for the +tag change to normalizeEmail (src/utils/pro.ts): which SESSION KV rows are keyed by an
// address the app no longer produces (one with a +tag, or upper case), and whether that address's canonical form
// already has rows of its own (a collision a person must settle by hand). It reads a key list; it writes nothing.
//
//   npx wrangler kv key list --binding SESSION --remote > /tmp/session-keys.json
//   node scripts/email-tag-audit.mjs /tmp/session-keys.json            # or: ... | node scripts/email-tag-audit.mjs -
//
// Prints a JSON report: { scanned, stale: [{ address, canonical, keys, canonicalKeys }], collisions }. Exit 0 when
// nothing is stale, 1 when something is. Addresses are printed: keep the report out of the repo and out of chat.
// Not covered: the R2 quota counters (keyed by a hash of the address) and Stripe's gop_email metadata, which
// normalizeEmail now canonicalizes on read.
import { readFileSync } from 'node:fs';

/** The same rule as normalizeEmail in src/utils/pro.ts (test/emailTagAudit.test.ts holds them together). */
export function canonical(raw) {
    const email = String(raw ?? '').trim().toLowerCase();
    const at = email.indexOf('@');
    if (at < 1 || at !== email.lastIndexOf('@')) return email;
    const local = email.slice(0, at);
    return `${local.split('+', 1)[0] || local}${email.slice(at)}`;
}

/** The address a key names: its one `:`-separated segment holding an `@`, or null. */
export function keyAddress(key) {
    const hits = String(key).split(':').filter((s) => s.includes('@'));
    return hits.length === 1 ? hits[0] : null;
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
    return { scanned: names.length, stale, collisions: stale.filter((s) => s.canonicalKeys.length).length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const src = process.argv[2];
    if (!src) { console.error('usage: node scripts/email-tag-audit.mjs <wrangler kv key list JSON file | ->'); process.exit(2); }
    const list = JSON.parse(readFileSync(src === '-' ? 0 : src, 'utf8'));
    if (!Array.isArray(list)) { console.error('expected the JSON array `wrangler kv key list` prints'); process.exit(2); }
    const report = audit(list.map((k) => (typeof k === 'string' ? k : k?.name)).filter((n) => typeof n === 'string'));
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.stale.length ? 1 : 0);
}
