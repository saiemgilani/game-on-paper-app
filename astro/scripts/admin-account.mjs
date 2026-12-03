// Make one entry of the ADMIN_ACCOUNTS Worker secret (named admin accounts,
// src/utils/adminAuth.ts). Prompts for the password without echoing it, or reads it
// from stdin when piped, and prints the entry; the password itself goes nowhere.
//
//   node scripts/admin-account.mjs <user> "<Display Name>" <owner|reviewer>
//   node scripts/admin-account.mjs <user> "<Display Name>" <owner|reviewer> --file ../../admin-accounts.json
//
// --file adds the entry to a JSON array file (replacing that user's old entry), which is
// what `npx wrangler secret put ADMIN_ACCOUNTS < file` wants. Keep the file outside the
// repo and delete it once the secret is set. The file is written owner-only (0600) on
// macOS and Linux; Windows ignores the mode, so there keep it in your own profile folder.
// A reviewer can run this themselves and send
// the owner just the printed entry: it holds a salted hash, never the password.
//
// The hash is src/utils/adminSession.ts's pbkdf2(), repeated because that file is
// TypeScript and this runs under bare node; test/adminAccounts.test.ts runs this script
// and signs in with its output, so the two cannot drift apart.
import { chmodSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const ITER = 100_000;   // the Workers runtime's PBKDF2 ceiling
const MIN_LEN = 12, MAX_LEN = 256;

const args = process.argv.slice(2);
const fileAt = args.indexOf('--file');
const file = fileAt >= 0 ? args.splice(fileAt, 2)[1] : null;
const [u, name, role] = args;
const fail = (msg) => { console.error(msg); process.exit(2); };
if (!u || !name || !role) fail('usage: node scripts/admin-account.mjs <user> "<Display Name>" <owner|reviewer> [--file accounts.json]');
if (!/^[a-z0-9-]{2,24}$/.test(u)) fail('user must be 2-24 characters of a-z, 0-9 and -');
// the Worker refuses this name (adminSession.ts parseAdminAccounts), so the whole secret would fail
if (u === 'admin-cookie') fail('admin-cookie is reserved');
if (!name.trim() || name.length > 60) fail('name must be 1-60 characters');
if (role !== 'owner' && role !== 'reviewer') fail('role must be owner or reviewer');
if (fileAt >= 0 && !file) fail('--file needs a path');

function readHidden(prompt) {
    return new Promise((resolve) => {
        process.stderr.write(prompt);
        const stdin = process.stdin;
        stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding('utf8');
        let s = '';
        const onData = (ch) => {
            for (const c of ch) {
                if (c === '\r' || c === '\n') {
                    stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData);
                    process.stderr.write('\n');
                    return resolve(s);
                }
                if (c === '\u0003') { process.stderr.write('\n'); process.exit(130); }
                if (c === '\u007f' || c === '\b') s = s.slice(0, -1);
                else s += c;
            }
        };
        stdin.on('data', onData);
    });
}

async function readPiped() {
    let s = '';
    for await (const chunk of process.stdin) s += chunk;
    return s.replace(/\r?\n$/, '');
}

let password;
if (process.stdin.isTTY) {
    password = await readHidden(`Password for ${u}: `);
    if (password !== await readHidden('Again: ')) fail('the two passwords differ');
} else {
    password = await readPiped();
}
if (password.length < MIN_LEN) fail(`the password must be at least ${MIN_LEN} characters`);
if (password.length > MAX_LEN) fail(`the password must be at most ${MAX_LEN} characters`);

const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, key, 256);
const b64 = (b) => Buffer.from(b).toString('base64');
const entry = { u, name: name.trim(), role, salt: b64(salt), hash: b64(new Uint8Array(bits)), iter: ITER };

if (file) {
    const list = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
    if (!Array.isArray(list)) fail(`${file} is not a JSON array`);
    const next = [...list.filter((e) => e?.u !== u), entry];
    const owners = next.filter((e) => e?.role === 'owner').length;
    // owner-only, whatever the umask: the file holds every account's salted hash. An existing
    // file is tightened before the write (writeFileSync keeps its mode); a new one is created 0600.
    if (existsSync(file)) chmodSync(file, 0o600);
    writeFileSync(file, JSON.stringify(next) + '\n', { mode: 0o600 });
    console.error(`wrote ${next.length} account(s) to ${file}` + (owners === 1 ? '' : ` -- WARNING: ${owners} owners; exactly one is required or the site keeps the shared login`));
} else {
    process.stdout.write(JSON.stringify(entry) + '\n');
}
