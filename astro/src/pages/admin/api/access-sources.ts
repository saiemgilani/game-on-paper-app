import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { teamById } from '../../../nba/data/teams';
import { readCapFile } from '../../../resources/nbaCap';
import { PRO_MBB_SEASON } from '../../../resources/pro';
import { isAdminOwner } from '../../../utils/adminAuth';
import { isFeatureEnabled } from '../../../utils/features';
import { sheetFor, unknownAdminFields } from '../../../utils/nbaCap';

export const prerender = false;

// The same four examples as /admin/access. No caller-selected keys or account reads.
// Presence alone cannot prove that a paid page renders or that a user has access.
async function objectStatus(key: string) {
    try {
        if (!env.PRO_BUCKET) return 'unconfigured';
        const object = await env.PRO_BUCKET.head(key);
        if (!object) return 'absent';
        return object.size > 0 ? 'present' : 'empty';
    } catch {
        return 'unavailable';
    }
}

async function mbb(rest: string) {
    // proMbbObject also tries last season until this season's reports are published.
    const [current, previous] = await Promise.all([PRO_MBB_SEASON, PRO_MBB_SEASON - 1]
        .map(year => objectStatus(`pro/mbb/${year}/${rest}`)));
    return { current, previous };
}

async function capStatus() {
    try {
        const read = await readCapFile();
        if (!read.ok) return read.reason;
        if (unknownAdminFields(read.file).length) return 'unsupported';
        const team = teamById(1610612751);
        return team && sheetFor(read.file, team.espn_id, team.tricode) ? 'present' : 'absent';
    } catch {
        return 'unavailable';
    }
}

export const GET: APIRoute = async ({ locals, request }) => {
    const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' };
    if (!isAdminOwner(locals) || !isFeatureEnabled('admin-access', locals))
        return new Response('Not found', { status: 404, headers });
    if (request.method !== 'GET') return new Response(null, { status: 405, headers });
    const [netsCap, odds, player, roster] = await Promise.all([
        capStatus(), objectStatus('pro/odds/odds.json'), mbb('players/5044426.json'), mbb('rosters/97.json'),
    ]);
    return Response.json({ netsCap, odds, mbb: { season: PRO_MBB_SEASON, player, roster } }, { headers });
};
