import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchOptions, loadChromium } from './browser.mjs';
import { pbkdf2Sync, randomBytes } from 'node:crypto';

function requireLoopback(origin) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Owner evidence requires a loopback preview');
}

// One throwaway account in the PR runner's isolated local build. No production
// credential, access override, or account record is involved.
export function localAccessReview() {
    const pass = randomBytes(24).toString('hex');
    const salt = randomBytes(16);
    const iter = 100_000;
    const username = 'route-review';
    const hash = pbkdf2Sync(pass, salt, iter, 32, 'sha256').toString('base64');
    return {
        bindings: {
            ADMIN_SESSION_SECRET: randomBytes(32).toString('hex'),
            ADMIN_ACCOUNTS: JSON.stringify([{ u: username, name: 'Local review', role: 'owner', salt: salt.toString('base64'), hash, iter }]),
        },
        async signIn(origin) {
            requireLoopback(origin);
            const response = await fetch(origin + '/admin/api/login', {
                method: 'POST', body: new URLSearchParams({ username, password: pass }),
                redirect: 'manual', signal: AbortSignal.timeout(15_000),
            });
            const cookie = response.headers.getSetCookie().find(c => c.startsWith('gop_admin=v2.'))?.split(';')[0];
            if (response.status !== 303 || !cookie) throw new Error('Local owner sign-in failed');
            return cookie;
        },
    };
}

// Use a fresh browser profile for each live measurement. A profile cookie is
// scoped to the local admin path. CLI headers would also reach third-party
// subresources and could end up in a published Lighthouse report.
export async function withOwnerBrowser(origin, cookie, measure) {
    requireLoopback(origin);
    if (!cookie.startsWith('gop_admin=v2.')) throw new Error('Missing temporary owner session');
    const chromium = await loadChromium();
    const opts = launchOptions();
    const profile = mkdtempSync(join(tmpdir(), 'gop-owner-'));
    let context;
    try {
        context = await chromium.launchPersistentContext(profile, {
            ...opts, args: [...opts.args, '--remote-debugging-port=0'],
        });
        await context.addCookies([{
            name: 'gop_admin', value: cookie.slice('gop_admin='.length),
            domain: '127.0.0.1', path: '/admin', httpOnly: true, sameSite: 'Lax',
        }]);
        const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Missing local browser port');
        return await measure(port);
    } finally {
        try {
            await context?.close();
        } finally {
            rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
        }
    }
}
