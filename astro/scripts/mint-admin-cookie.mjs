// Print a `gop_admin` session cookie value, so a headless run
// (scripts/visual-check.mjs, the pr-evidence workflow) can shoot admin-only UI.
// The admin tools on the game page render for nobody without one, so a matrix
// shot without it is a shot of the feature being absent.
//
// Shared login (no ADMIN_ACCOUNTS configured, as in the pr-evidence build):
//   VISUAL_CHECK_COOKIES="gop_admin=$(node scripts/mint-admin-cookie.mjs "$ADMIN_PASS")" \
//     BASE=http://127.0.0.1:4321 npm run visual-check -- /game/401856682
// Named account (ADMIN_ACCOUNTS + ADMIN_SESSION_SECRET configured): the user must be
// in ADMIN_ACCOUNTS, and --ver must equal its KV admin:sessver:<user> (0 until it signs out):
//   ADMIN_SESSION_SECRET=... node scripts/mint-admin-cookie.mjs --user saiem [--ver 0]
//
// The construction is src/utils/adminSession.ts's, repeated here because that
// file is TypeScript and this runs under bare node. test/adminGameTools.test.ts
// and test/adminAccounts.test.ts assert values minted this way verify, so the two
// cannot drift apart.
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const user = opt('--user');
const ver = Number(opt('--ver') ?? 0);
const secret = user ? process.env.ADMIN_SESSION_SECRET : (args[0] ?? process.env.ADMIN_PASS);
if (!secret || (user && !/^[a-z0-9-]{2,24}$/.test(user)) || !Number.isInteger(ver) || ver < 0 || ver > 999_999_999) {
    console.error('usage: node scripts/mint-admin-cookie.mjs <ADMIN_PASS>  (or set ADMIN_PASS)\n'
        + '       ADMIN_SESSION_SECRET=... node scripts/mint-admin-cookie.mjs --user <user> [--ver 0-999999999]');
    process.exit(2);
}
const ttlS = Number((user ? args[0] : args[1]) ?? 12 * 60 * 60);
// a named session past the 12 h lifetime would print a cookie verifyAdminSession refuses at once
if (user && (!Number.isInteger(ttlS) || ttlS < 1 || ttlS > 12 * 60 * 60)) {
    console.error('--user sessions take a TTL of 1-43200 seconds (12 h, the session lifetime)');
    process.exit(2);
}
const expiry = Math.floor(Date.now() / 1000) + ttlS;
const msg = user ? `gop-admin:v2:${user}:${ver}:${expiry}` : `gop-admin:${expiry}`;
const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
process.stdout.write(user ? `v2.${user}.${ver}.${expiry}.${hex}` : `v1.${expiry}.${hex}`);
