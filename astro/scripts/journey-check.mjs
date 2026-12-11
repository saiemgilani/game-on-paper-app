// The nightly signed-in journey (.github/workflows/journey.yml): sign in as the test customer, open /account, and
// render one Plus-gated page. Public-route checks never see a broken sign-in, session or entitlement read; this does.
//
//   BASE=https://gameonpaper.com JOURNEY_KEY=... ADMIN_PASS=... JOURNEY_BYPASS=... node scripts/journey-check.mjs
//
// JOURNEY_KEY      the key POST /api/journey-token takes (the Worker holds the same value, and JOURNEY_EMAIL, the test
//                  customer's address). Unset: nothing is checked, the run says "not set up" and exits 0, so the
//                  workflow can merge before the test customer exists.
// ADMIN_PASS       mints the preview cookie, which the sign-in and Plus pages need while 'pro' and 'gop-plus' are
//                  'preview' (as the flag-evidence job does). Harmless once they are on.
// JOURNEY_BYPASS   the Cloudflare skip rule's key (the CF_EVIDENCE_BYPASS secret), sent as the cookie gop_evidence.
// DISCORD_ALERT_WEBHOOK_URL  where a failure is posted. Unset: the failed run is the only alert.
// Exit 1 when a step fails; every failure is printed, and none carries a secret or the customer's address.
import { appendFileSync } from 'node:fs';
import { gradeJourneyPage, journeyAlert, journeyFetch, journeySignIn, JOURNEY_PAGES, mintPreviewCookie } from './lib/journey.mjs';

const BASE = (process.env.BASE ?? 'https://gameonpaper.com').replace(/\/+$/, '');
const KEY = (process.env.JOURNEY_KEY ?? '').trim();
const BYPASS = (process.env.JOURNEY_BYPASS ?? '').trim();
const HOOK = (process.env.DISCORD_ALERT_WEBHOOK_URL ?? '').trim();
const summary = (md) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`); };

if (!KEY) {
    const msg = 'Signed-in journey not set up: the JOURNEY_KEY secret is unset, so nothing was checked.';
    console.log(`::notice title=Journey not set up::${msg}`);
    summary(`### ${msg}`);
    process.exit(0);
}

const jar = {
    ...(BYPASS ? { gop_evidence: BYPASS } : {}),
    ...(process.env.ADMIN_PASS ? { gop_preview: mintPreviewCookie(process.env.ADMIN_PASS) } : {}),
};
const failures = [];
const passed = [];

const signIn = await journeySignIn({ base: BASE, key: KEY, jar });
if (!signIn.ok) {
    failures.push({ step: `sign in (${signIn.step})`, problem: signIn.problem });
} else {
    passed.push(`signed in, landed on ${signIn.landing}`);
    for (const page of JOURNEY_PAGES) {
        let problem;
        try {
            const res = await journeyFetch(BASE, page.path, jar);
            problem = gradeJourneyPage(page, { status: res.status, body: await res.text(), location: res.headers.get('location') ?? '' });
        } catch (e) {
            problem = `no answer: ${e?.name ?? 'error'} ${String(e?.message ?? e).slice(0, 120)}`;
        }
        if (problem) failures.push({ step: `${page.name} (${page.path})`, problem }); else passed.push(`${page.name} (${page.path}) rendered`);
    }
}

for (const p of passed) console.log(`ok   ${p}`);
for (const f of failures) console.log(`FAIL ${f.step}: ${f.problem}\n::error title=Signed-in journey failed::${f.step}: ${f.problem}`);
summary([`### Signed-in journey on ${BASE}: ${failures.length ? 'FAILED' : 'ok'}`, '', ...passed.map((p) => `- ok: ${p}`), ...failures.map((f) => `- FAIL: ${f.step}: ${f.problem}`)].join('\n'));

if (!failures.length) process.exit(0);
if (HOOK) {
    const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';
    try {
        const res = await fetch(HOOK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(journeyAlert(BASE, failures, runUrl)), signal: AbortSignal.timeout(15_000) });
        console.log(res.ok ? 'alert posted to Discord' : `Discord answered HTTP ${res.status}: the alert was not posted`);
    } catch (e) {
        console.log(`Discord did not answer (${e?.name ?? 'error'}): the alert was not posted`);
    }
} else {
    console.log('DISCORD_ALERT_WEBHOOK_URL is unset: no Discord alert, this failed run is the alert');
}
process.exit(1);
