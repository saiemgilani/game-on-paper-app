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

// Recognize only the paired Chromium messages captured in run 51866340327.
// A script mentioned by an app exception is not enough to attribute the failure.
// Classify after grading. Never infer the contents of a redacted console.
function classify(load) {
    const { insights, errors, problems } = load;
    if (!insights?.cors || !insights.failed || insights.response !== null ||
        load.http !== 200 || load.ok !== false || !Array.isArray(errors) || errors.length !== 2 ||
        errors.some(error => typeof error !== 'string') || !Array.isArray(problems) ||
        problems.length !== 1 || problems[0] !== '2 console errors: ' + errors[0]) return 'other';
    if (errors.every(error => error === 'paid page console error')) return 'redacted';
    const cors = errors.find(error => error.startsWith("Access to script at '") && error.includes('blocked by CORS policy'));
    const failed = errors.find(error => error.startsWith('Failed to load resource: net::ERR_FAILED '));
    const url = cors?.split("'")[1];
    // The diagnostic listener also sees query strings and subpaths. Restrict
    // attribution to the versioned script and origin seen in the capture.
    return url && /^https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js\/v[a-f0-9]+$/.test(url)
        && cors.startsWith("Access to script at '" + url + "' from origin 'https://gameonpaper.com' has been blocked by CORS policy")
        && failed === 'Failed to load resource: net::ERR_FAILED ' + url
        ? 'paired' : 'other';
}

export function insightsSummary(cards) {
    const flags = [];
    const loads = new Map();
    const versions = new Set();
    let additionalFailures = 0;
    const cors = new Set();
    // A route can serve multiple flags with different required roots. If any
    // copy fails a second check, keep the whole route/device pair under review.
    const other = new Set();
    for (const card of cards) {
        let affected = false;
        for (const load of card.checks.E2.loads) {
            const key = JSON.stringify([load.route, load.device]);
            if (!load.insights) {
                // A conflicting success is evidence of intermittent behavior.
                other.add(key);
                continue;
            }
            affected = true;
            for (const version of card.servedVersions?.[load.route] ?? []) versions.add(version);
            const kind = classify(load);
            if (loads.has(key) && loads.get(key) !== kind) other.add(key);
            loads.set(key, kind);
            if (load.insights.cors) cors.add(key);
        }
        if (!affected) continue;
        flags.push(card.flag);
        if (Object.entries(card.checks).some(([id, check]) => id !== 'E2' && check?.status === 'fail')) {
            additionalFailures++;
        }
    }
    if (!flags.length) return '';
    const counts = { paired: 0, redacted: 0, other: 0 };
    const devices = { mobile: 0, desktop: 0, unknown: 0 };
    for (const [key, kind] of loads) {
        counts[other.has(key) ? 'other' : kind]++;
        const device = JSON.parse(key)[1];
        devices[device === 'mobile' || device === 'desktop' ? device : 'unknown']++;
    }
    return [
        '### Cloudflare Insights console errors',
        '',
        'Affected preview loads: ' + loads.size + ' (' + cors.size + ' with CORS errors).',
        'HTTP 200 with only the captured beacon error pair: ' + counts.paired + '.',
        'Redacted console, attribution unverified: ' + counts.redacted + '.',
        'Mixed failures or other signatures: ' + counts.other + '.',
        'Mobile: ' + devices.mobile + '. Desktop: ' + devices.desktop + '. Unknown device: ' + devices.unknown + '.',
        'Distinct recorded builds on affected routes: ' + versions.size + '.',
        'Affected flags also failing checks outside E2: ' + additionalFailures + '.',
        'Compare the blocked script in a clean profile. Inspect mixed and redacted loads separately. No errors waived.',
        '',
        'Affected flags (' + flags.length + '): ' + flags.join(', '),
        '', '',
    ].join('\n');
}
