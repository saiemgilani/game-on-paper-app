// The Cloudflare Insights script produced the same CORS error on 24 flags in
// run 51462463992. Keep the errors blocking. Report only named, bounded
// diagnostics, never request URLs, full headers, cookies or response bodies.
const script = /^https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js(?:[/?#]|$)/;
const scriptInMessage = /https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js(?:[/?#'"]|$)/;

export function watchInsights(page, base) {
    let response;
    let failed = false;
    page.on('response', res => {
        if (!script.test(res.url())) return;
        const headers = res.headers();
        const allow = headers['access-control-allow-origin'];
        response = {
            status: res.status(),
            allowed: !allow ? 'absent' : allow === '*' ? 'any' : allow === new URL(base).origin ? 'site' : 'other',
            challenge: headers['cf-mitigated'] === 'challenge',
            redirect: !!res.request().redirectedFrom() || (res.status() >= 300 && res.status() < 400 && !!headers.location),
        };
    });
    page.on('requestfailed', req => { if (script.test(req.url())) failed = true; });
    // Chromium may conceal a blocked script's response entirely.
    return errors => {
        const affected = errors.filter(e => script.test(e.url) || scriptInMessage.test(e.text));
        if (!affected.length) return null;
        return { cors: affected.some(e => /CORS policy/i.test(e.text)), failed, response: response ?? null };
    };
}

export function insightsSummary(cards) {
    const flags = [];
    const loads = new Set();
    const cors = new Set();
    for (const card of cards) {
        const affected = card.checks.E2.loads.filter(load => load.insights);
        if (!affected.length) continue;
        flags.push(card.flag);
        for (const load of affected) {
            const key = JSON.stringify([load.route, load.device]);
            loads.add(key);
            if (load.insights.cors) cors.add(key);
        }
    }
    if (!flags.length) return '';
    return [
        '### Cloudflare Insights console errors',
        '',
        'Affected preview loads: ' + loads.size + ' (' + cors.size + ' with CORS errors).',
        'Check E2 load details for other failures. No errors waived.',
        '',
        'Affected flags (' + flags.length + '): ' + flags.join(', '),
        '', '',
    ].join('\n');
}
