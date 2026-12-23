import type { FlagName } from '../registry';
import { CFB_FINAL, MBB_FINAL, type FlagEvidence } from './shared';

export const platform = {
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
            + 'pages load, a checkout reaching Stripe from /preview/pricing, and /admin/access showing a page sample; the promoting PR '
            + 'also renames the header in public/_headers. After it is live, open /changelog and /changelog/latest: they are '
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
    'agent-demo': {
        leagues: ['cfb'], routes: ['/for/agents', '/for/agents?player=4428993&season=2025'], reads: [],
        sources: ['links into the free player and team pages; no read of its own'], prs: [469],
    },
    'print-export': {
        // a board (tables only: Print), an NFL team page (radar PNGs), a football final and a basketball one; the
        // Matchup Builder and the college team page render the same component
        leagues: ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'],
        routes: ['/year/2025/teams', '/nfl/year/2025/team/12', CFB_FINAL, MBB_FINAL],
        reads: [], sources: ["each surface's own rendered tables and charts (no new read)"],
        prs: [854, 906, 984],
        todo: 'after promotion: run purge-game-cache with tags=game-completed, or cached finals keep a page without the button',
    },
    'hide-columns': {
        // one board per table shape: football players and teams, the basketball two-row header, and the NBA leaders' island
        leagues: ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'],
        routes: ['/nfl/year/2025/players/passing', '/year/2025/teams/differential', '/nba/leaderboards', '/nba/leaders'],
        reads: [], sources: ["each board's own rendered table (no new read)"],
        prs: [999], todo: 'after promotion: run purge-game-cache with tags=season,nba,wnba,mbb,wbb, or cached boards keep a page without the menu',
    },
    'admin-accounts': {
        // owner-only, behind the admin login: no public route renders it, and no preview viewer without an owner session sees it
        leagues: ['site'], routes: ['/admin/login'], reads: [],
        sources: ['KV: GOP_ADMIN admin:account:<user> and admin:sessver:<user>', 'the ADMIN_ACCOUNTS secret'],
        selector: null, gates: ['owner-decision'], prs: [767],
        todo: 'before promotion: the owner adds a reviewer, signs in as them through the first-sign-in password change, '
            + 'resets and removes them, and checks each step in the Audit tab; then the README calls admin-accounts.ps1 break-glass only',
    },
} satisfies Partial<Record<FlagName, FlagEvidence>>;
