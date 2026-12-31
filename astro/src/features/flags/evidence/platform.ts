import type { FlagName } from '../registry';
import { CFB_FINAL, MBB_FINAL, stats, type FlagEvidence } from './shared';

export const platform = {
    'task-navigation': {
        leagues: ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'],
        routes: ['/', '/nfl', '/nba/scoreboard', '/wbb/scoreboard'],
        reads: [], sources: ['Header navigation and league configuration'], selector: '[data-flag="task-navigation"]',
        gates: ['owner-decision'], prs: [1186],
        todo: 'Compare finding scores, team stats, a player and a research tool in each league. Verify keyboard, touch, zoom and safe areas before promotion.',
    },
    'site-menu': {
        leagues: ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'],
        routes: ['/', '/pages', '/nba/pages', '/wbb/pages'],
        reads: [], sources: ['Header navigation and league configuration'], selector: null,
        gates: ['owner-decision'], prs: [1273],
        todo: 'In the preview switcher pick "New menu" and walk every section in each league, as Free, Plus and Pro. After promotion run purge-game-cache with tags=league-flip.',
    },
    'easy-read': {
        leagues: ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'],
        routes: ['/team/61', '/year/2025/team/61', '/nfl/year/2025/team/12', '/nba/leaderboards'],
        reads: [], sources: ['Page notes and tables'], selector: null,
        gates: ['owner-decision'], prs: [1273],
        todo: 'On a phone open a team season in each league: tap More on a note, scroll a wide table to its end, turn the phone. Check VoiceOver or TalkBack reads a cut note whole.',
    },
    'admin-flag-lifecycle': {
        leagues: ['site'], routes: ['/admin/flag-lifecycle?admin_view=preview'], reads: [],
        sources: ['Feature registry, policy and deployment history'], selector: null, gates: ['owner-decision'], prs: [1184],
        todo: 'As a named owner, verify the filters and history. A signed-out login redirect cannot verify the dashboard.',
    },
    'admin-dataset-impact': {
        leagues: ['site'], routes: ['/admin/dataset-impact?admin_view=preview'], reads: [],
        sources: ['Flag evidence and static dataset catalog'], prs: [1278], selector: null, gates: ['owner-decision'],
        todo: 'As a named owner, search for a release and filter its downstream features by league. Verify a reviewer gets no results page.',
    },
    'admin-access': {
        leagues: ['site'], routes: ['/admin/access?admin_view=preview'], reads: [], sources: ['Named owner session and the site entitlement rules'],
        selector: null, gates: ['owner-decision'], prs: [933],
        todo: 'A login screen cannot prove ownership. As a named owner check /admin/access?admin_view=preview for all tiers and both add-ons. Verify a reviewer cannot open a snapshot.',
    },
    'csp-enforce': {
        // a response header, not markup: a page that loads whole under it is the evidence
        leagues: ['site', 'nfl'], routes: ['/', CFB_FINAL, '/nfl/players/3139477', '/pricing'], reads: [], selector: null,
        sources: ['utils/securityHeaders.ts CSP_DIRECTIVES', 'Workers logs: csp-report lines'], gates: ['owner-decision'],
        prs: [989],
        todo: 'before promotion: a week of csp-report lines in the Workers logs (seven days are kept) naming nothing our own '
            + 'pages load (count the lines with policy "current": "other" is a page under an earlier or altered policy), '
            + 'a checkout reaching Stripe from /preview/pricing, and /admin/access showing a page sample; the promoting PR also '
            + 'renames the header in public/_headers. After it is live, open /changelog and /changelog/latest: they are '
            + 'prerendered, so preview never enforces it there',
    },
    'about-page': {
        leagues: ['site'], routes: ['/about'], reads: [], sources: ["the page's own copy"], gates: ['owner-decision'], prs: [376],
    },
    'pwa': {
        // the install line is hidden until the browser offers an install (or on iOS), so its root is found, not seen
        leagues: ['site'], routes: ['/', CFB_FINAL], reads: [],
        sources: ['static files: public/app.webmanifest, public/sw.js, public/offline.html',
            "the middleware's X-GOP-Offline header on a settled final (utils/pwa.ts)"],
        gates: ['owner-decision'], prs: [825],
        todo: 'before promotion: signed out of /admin (an admin render is never kept), install from Android Chrome and iOS Safari, '
            + 'then read a final game offline in each; after the promoting deploy, purge-game-cache tags=league-flip',
    },
    'web-push': {
        // the bell renders only with the VAPID public key set and on a game that has not finished, and stays hidden until
        // the browser shows it has push, so no sample page can show it: the final is measured to show the page unchanged
        leagues: ['cfb', 'nfl'], routes: [CFB_FINAL], reads: [], selector: null,
        sources: ["ESPN's game summary (the cron's final check)", 'KV: ESPN_API_CACHE push:watch:* follows',
            'secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY; WEB_PUSH_SEND (go-live switch)'],
        requires: ['pwa'], gates: ['owner-decision'], prs: [827],
        todo: 'before promotion: set the VAPID pair, follow a game from an installed app on Android Chrome and iOS (16.4+), '
            + 'set WEB_PUSH_SEND=1 and see the final arrive; for scale, key follows by kickoff (the list reads 5,000 at most, '
            + 'sorted by subscription) and read finals from the scoreboard (one call a league, not a summary a game), and bound '
            + 'follows made from fabricated endpoints (Turnstile on a first follow, or a global cap); '
            + 'after the promoting deploy, purge-game-cache tags=league-flip',
    },
    'hide-columns-more': {
        leagues: ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'], routes: ['/best-games?season=2025', '/nfl/teams', '/rankings', '/nfl/rankings'],
        reads: [], requires: ['hide-columns'], sources: ["client-side only: the menu reads the page's own table"], selector: '[data-flag="hide-columns"]',
        gates: ['owner-decision'], prs: [1057],
    },
    'data-checks': {
        leagues: ['cfb', 'nfl'], routes: ['/data-sources', '/nfl/data-sources'], reads: [], requires: ['data-status'],
        sources: ['sportsdataverse-data releases: espn_cfb_qa and espn_nfl_qa, the season summary file'], gates: ['owner-decision'], prs: [1060],
    },
    'data-error-report': {
        leagues: ['site'], routes: ['/report-error', '/teams'], reads: [],
        // The footer carries the same flag on both pages. It cannot prove the form loaded.
        selectors: {
            '/report-error': '[data-flag="data-error-report"] form#report-form textarea#report-wrong',
            '/teams': '[data-flag="data-error-report"] a[href*="/report-error"]',
        },
        sources: ['a form post to the feedback forum (DISCORD_INBOX_WEBHOOK_URL) and the feedback tracker (KV GOP_ADMIN); reads nothing'],
        gates: ['owner-decision'], prs: [1071],
        todo: 'before promotion: both Turnstile keys set, and the privacy page public (legal-pages: it says what the form keeps once this is on)',
    },
    'legal-pages': {
        leagues: ['site'], routes: ['/terms', '/privacy'], reads: [],
        sources: ["the pages' own text; which optional parts show comes from the flags and secrets in utils/legalPages.ts"],
        gates: ['owner-decision'], prs: [1133],
        todo: 'before promotion: the effective date and mailing address set, and each optional part of the privacy page checked against what is on that day',
    },
    'coach-sort-dir': {
        leagues: ['cfb', 'nfl', 'nba', 'mbb'], routes: ['/year/2025/coaches/fourth-downs?sort=go_rate_when_model_says_kick', '/nfl/coaches/efficiency?dir=asc', '/nba/coaches?sort=def_rtg&dir=desc'],
        reads: ['cfb/coach_tendencies', 'nfl/coach_careers', ...stats(['coach_careers'], ['nba'])], gates: ['owner-decision'], prs: [1057],
    },
    'agent-demo': {
        leagues: ['cfb'], routes: ['/for/agents', '/for/agents?player=4428993&season=2025'], reads: [],
        sources: ['links into the free player and team pages; no read of its own'], prs: [469],
    },
    'admin-accounts': {
        // owner-only, behind the admin login: no public route renders it, and no preview viewer without an owner session sees it
        leagues: ['site'], routes: ['/admin/login'], reads: [],
        sources: ['KV: GOP_ADMIN admin:account:<user> and admin:sessver:<user>', 'the ADMIN_ACCOUNTS secret'],
        selector: null, gates: ['owner-decision'], prs: [767],
        todo: 'before promotion: the owner adds a reviewer, signs in as them through the first-sign-in password change, '
            + 'resets and removes them, and checks each step in the Audit tab; then the README calls admin-accounts.ps1 break-glass only',
    },
    'panel-toggle-all': {
        leagues: ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'], routes: ['/game/401628333', '/nba/game/401811022', '/year/2025/team/61', '/nfl/year/2025/team/12'],
        reads: [], sources: ['the page itself'], gates: ['owner-decision'], prs: [1102],
    },
    'glossary-term-pages': {
        leagues: ['cfb', 'nfl'], routes: ['/glossary/expected-points-added-epa', '/nfl/glossary/expected-points-added-epa', '/glossary'], reads: [],
        sources: ['files in the repository: the glossary entries (static/glossary.json), the long text (static/glossary-terms/*.md) and the season benchmarks (static/glossary-benchmarks.json); nothing is read'], gates: ['owner-decision'], prs: [1134],
        todo: 'before promotion: both owners agree to pages beside the glossary (#226 kept every definition on one page; parked 2026-12-03 until search data came in). A demotion after that needs purge-game-cache tags=glossary,season,nba,wnba,mbb,wbb: the pages cache for a day, and the leaderboards whose column help links to them for three',
    },
} satisfies Partial<Record<FlagName, FlagEvidence>>;
