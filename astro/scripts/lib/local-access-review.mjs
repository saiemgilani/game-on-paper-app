import { pbkdf2Sync, randomBytes } from 'node:crypto';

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
            if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Owner evidence requires a loopback preview');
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
