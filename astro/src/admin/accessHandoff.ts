import { getSecret } from 'astro:env/server';
import { adminAuthConfig } from '../utils/adminAuth';

// The caller must already be a named owner. Keep raw configuration and
// identities on the server. No customer, report or session-store reads.
export function accessHandoff() {
    const cfg = adminAuthConfig();
    if (cfg.mode !== 'accounts') return null;
    const user = getSecret('ADMIN_USER');
    const pass = getSecret('ADMIN_PASS');
    const basic = !user && !pass ? 'absent' : user && pass ? 'configured' : 'incomplete';
    return {
        basic,
        sameSigningKey: Boolean(pass && cfg.sessionSecret === pass),
    } as const;
}
