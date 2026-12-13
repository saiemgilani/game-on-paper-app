#!/usr/bin/env node
// Makes the VAPID key pair 'web-push' signs its pushes with (src/utils/webPush.ts), in the form the Worker reads:
// VAPID_PUBLIC_KEY is the 65-byte public point and VAPID_PRIVATE_KEY the 32-byte private scalar, both base64url.
//
//   node scripts/vapid-keys.mjs          prints the pair (nothing is written to disk)
//   node scripts/vapid-keys.mjs --put    sets both as Worker secrets through `npx wrangler secret put`, printing only
//                                        the public key
//
// The private key need not be kept anywhere else: a new pair only orphans the follows made under the old one (each lasts
// days at most), and the bell replaces a subscription made under an old key the next time it is pressed. Setting the
// pair turns on the bell for viewers the flag is on for; nothing is sent until WEB_PUSH_SEND is "1".
import { spawnSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const publicKey = b64url(new Uint8Array(await webcrypto.subtle.exportKey('raw', pair.publicKey)));
const privateKey = (await webcrypto.subtle.exportKey('jwk', pair.privateKey)).d;

if (process.argv.includes('--put')) {
    for (const [name, value] of [['VAPID_PUBLIC_KEY', publicKey], ['VAPID_PRIVATE_KEY', privateKey]]) {
        const r = spawnSync('npx', ['wrangler', 'secret', 'put', name], { input: value, stdio: ['pipe', 'inherit', 'inherit'], shell: process.platform === 'win32' });
        if (r.status !== 0) { console.error(`wrangler secret put ${name} failed`); process.exit(1); }
    }
    console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY set (not shown).`);
} else {
    console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}`);
}
