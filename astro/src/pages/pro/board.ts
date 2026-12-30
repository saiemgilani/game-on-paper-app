import type { APIRoute } from 'astro';
import { isFeatureEnabled } from '../../utils/features';
import { parseBoardFilters, proAllows } from '../../utils/pro';
import { digestEnabled, readBoard, writeBoard, writeFilters } from '../../resources/pro';
import { capRequest, tooLarge } from '../../utils/feedback';

export const prerender = false;

// The Portal Board's form target (pages/pro/portal.astro, and portal/match.astro's Save). action=add|remove keeps
// a row on the viewer's own board; action=filters|clear-filters saves or clears the
// filters the morning digest matches. Back to the board view the form came from.
// Entitled viewers only: the middleware has already turned everyone else away.
export const POST: APIRoute = async ({ request, locals }) => {
    const email = locals.pro?.email;
    if (!email || !locals.pro || !proAllows(locals.pro, '/pro/board'))
        return new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    let form: FormData;
    try {
        const capped = await capRequest(request, 4 * 1024); // a few short fields
        if (!capped) return tooLarge();
        form = await capped.formData();
    } catch { return new Response('Bad request', { status: 400 }); }
    // men's college basketball's board (pages/pro/mbb/portal.astro) has its own list and no digest
    const leagues = form.getAll('league');
    if (leagues.length > 1 || form.getAll('action').length !== 1 ||
        (leagues.length && leagues[0] !== 'cfb' && leagues[0] !== 'mbb')) return new Response('Bad request', { status: 400 });
    const mbb = leagues[0] === 'mbb';
    if (mbb && !isFeatureEnabled('pro-mbb', locals)) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    const league = mbb ? 'mbb' : 'cfb';
    const action = String(form.get('action') ?? '');
    const key = String(form.get('key') ?? '').slice(0, 200);
    if ((action === 'add' || action === 'remove') && key) {
        const keys = await readBoard(email, league);
        await writeBoard(email, action === 'add' ? [...keys, key] : keys.filter((k) => k !== key), league);
    } else if (!mbb && (action === 'filters' || action === 'clear-filters')) {
        let filters = null;
        if (action === 'filters') {
            if (!digestEnabled()) return new Response('Morning email is off. Return to the portal board. Your saved filters are unchanged.', { status: 409, headers: { 'Cache-Control': 'no-store' } });
            // Permissive query parsing is fine for browsing. A dropped filter here
            // would silently subscribe the viewer to a broader set of entrants.
            filters = parseBoardFilters(Object.fromEntries(form));
            for (const [field, value] of form) {
                if (field === 'action' || field === 'league' || field === 'back') continue;
                if ((field !== 'pos' && field !== 'metric' && field !== 'min') || form.getAll(field).length !== 1
                    || filters[field] === undefined || value !== String(filters[field])) {
                    return new Response('Bad request', { status: 400, headers: { 'Cache-Control': 'no-store' } });
                }
            }
        }
        try {
            await writeFilters(email, filters);
        } catch {
            // A lost acknowledgement cannot tell us whether the change stuck.
            return new Response('We could not confirm your email preferences. Reload the portal board to check them before trying again.',
                { status: 503, headers: { 'Cache-Control': 'no-store' } });
        }
    } else {
        return new Response('Bad request', { status: 400 });
    }
    // same-site board views only, so the form cannot be turned into an open redirect; printable characters only (no
    // backslash), since a line break or an accented letter in Location throws after the save is made
    const back = String(form.get('back') ?? '');
    const home = mbb ? '/pro/mbb/portal' : '/pro/portal';
    const location = (mbb ? /^\/pro\/mbb\/portal(\?[!-[\]-~]*)?$/ : /^\/pro\/portal(\/match)?(\?[!-[\]-~]*)?$/).test(back) ? back : home;
    return new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store' } });
};
