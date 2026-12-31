import type { FeatureState } from '../types';

export const platform = {
    // Preview the league directory, five desktop tasks and narrow-screen shortcuts over the gated Header links.
    'task-navigation': 'preview',
    // The regrouped menu (owner 2026-12-30): Scores, Teams, Players, Season and Tools in every league, Rosters in college
    // football, one line for each group of pages, the group's tabs across its pages, a shortcut row on the scoreboard and
    // /pages, every page in one list (utils/siteMenu.ts). Seen with the preview switcher's "New menu".
    'site-menu': 'preview',
    // Easier reading on a phone (owner 2026-12-30): a note longer than two lines shows two and a More button, a row of menus
    // sits two to a line, and a table wider than the screen fades at the edge with more columns (components/EasyReadHead.astro). Seen in the preview switcher with "Everything open" or "New menu", like the Header's entries.
    'easy-read': 'preview',
    // Owner-only lifecycle review for release flags and ongoing controls.
    'admin-flag-lifecycle': 'preview',
    // Owner-only reverse lookup for declared feature inputs. No live reads or refresh actions.
    'admin-dataset-impact': 'preview',
    // Owner-only plan comparison and sandboxed page previews from Admin → Route access.
    'admin-access': 'preview',
    // The content security policy, enforced: the browser refuses scripts, images, frames and form posts from anywhere the
    // policy does not name (utils/securityHeaders.ts), where Report-Only just reports them to /api/csp-report. In preview,
    // only a preview viewer's pages enforce it (an admin's too, with the preview cookie, ?admin_view=preview or
    // ?flags=csp-enforce:on), so the site can be walked through with it on. Not the prerendered pages (/changelog,
    // /changelog/latest): public/_headers is the same for everyone.
    // To enforce it for everyone (the owner's yes, after a clean week of reports): 'on' here and the header renamed to
    // Content-Security-Policy in public/_headers, which a test holds to this state. The header is added after the page
    // cache, so neither way needs a purge (a final game a browser kept for offline, with 'pwa', keeps the header it was
    // stored with). To turn it back off: revert that commit and deploy; faster, roll the whole
    // Worker back to its previous version in the Cloudflare dashboard (Deployments) or with `wrangler rollback`, which
    // takes seconds and holds until the next deploy.
    'csp-enforce': 'preview',
    // The About page (/about): who builds the site, with each person's bio. All three bios are in;
    // promote to 'on' (the owner's call) to publish the URL and the footer link.
    'about-page': 'preview',
    // The header search box (components/search/SiteSearch.svelte) and the
    // GET /api/search proxy it calls, which 404s for every other viewer. Hits
    // into a gated namespace are dropped per viewer: players while
    // 'player-pages' is off (football only), NFL rows while 'nfl' is off, and
    // a basketball league's while its own flag is. The glossary renders per request,
    // with separate cache handling for authenticated viewers.
    'site-search': 'on',
    // The data-status table in /data-sources' Freshness section: when each season surface
    // last refreshed (its table's /v1/meta stamp, the one that stamps and keys the surface
    // itself; utils/freshness.ts STATUS_SURFACES), plus one "Live from ESPN" row. The page is
    // SSR for this (5 min edge cache); off, its HTML is unchanged and it reads nothing.
    'data-status': 'on',
    // ACC-2026-0487: on /data-sources and /nfl/data-sources, how many of the season's games passed every play-by-play check,
    // the problems found most often, and a Source column on the data-status table. The results are the public summary file on
    // sportsdataverse-data's espn_cfb_qa and espn_nfl_qa releases (resources/dataChecks.ts); when it can't be read the section
    // is left out. On promotion: purge-game-cache tags=data-sources.
    // Off: both pages are byte-for-byte today's and nothing is read.
    'data-checks': 'preview',
    // /for/agents: a guided tour of the free player and team pages with talking points for a player's
    // representatives (the TBA call). Links follow ?player=&season=&team=. No reads, no header link.
    'agent-demo': 'preview',
    // The team's "Send feedback" button (components/FeedbackButton.astro, in the Footer every page shell renders) and
    // its endpoint, POST /admin/api/feedback, which posts each report to the #gop-inbox Discord forum
    // (utils/feedback.ts). Admin-only on top of the flag: the button renders only for a request the middleware
    // authenticated with the gop_admin cookie, and that render is never cached (withPreviewCacheGuard), so no public
    // page carries it whatever this says. 'on' still means admins only. Off: no button, and the endpoint answers 404.
    'feedback-inbox': 'on',
    // The glossary's search box, and with two sports on the page (a basketball league public) its All / Football /
    // Basketball chips, plus the Header's and Footer's link opening it filtered to the league's sport
    // (components/glossary/GlossaryFilter.astro, utils/glossaryNav.ts). The glossary uses the
    // public state even in preview. Off: no search, no chips, and the Header and Footer link to the plain /glossary.
    'glossary-filter': 'on',
    // ACC-2026-0153 (on; owner 2026-12-05): a team logo or player headshot that fails to load (a broken-image icon or a gap today), a TBD
    // playoff slot and ESPN's generic art (default-team-logo, nophoto) show the site's own grey art: a shield for a
    // team, a silhouette for a player (public/assets/img/fallback/). One inline script from the Footer
    // (utils/imageFallback.inline.js: capture-phase error/load listeners, a sweep, a check of DarkModeLogos'
    // content: url() logos), plus the scoreboard's TBD rows, the headshot fallbacks and the win probability chart's
    // logos. Off: no script, and every page's markup is byte-for-byte the pre-flag page's
    // (test/imageFallback.render.test.ts); client chunks that import utils/league.ts change hash, not behaviour.
    'image-fallback': 'on',
    // NM-0385 phase 0: Game on Paper as an installable app. The head links public/app.webmanifest (standalone, theme
    // color, shortcuts, maskable icons) in place of site.webmanifest, and the Footer (components/PwaInstall.astro)
    // registers public/sw.js and shows an install line when there is something to offer: the browser's install prompt,
    // or the Add to Home Screen steps on iOS. The worker is network first for pages, so a live page is never served
    // from it; it keeps a copy only of a page the middleware marks X-GOP-Offline (utils/pwa.ts: a settled final, its
    // cache still a final's full year, never an admin, Plus or Pro render), plus the hashed static files, and shows
    // public/offline.html for any other page when the network is gone. It never touches /account, /billing, /pro,
    // /plus, /admin or /api. Off: no header, the old manifest link and no Footer line, byte-for-byte
    // (test/pwa.render.test.ts). A browser that registered the worker keeps it after a demotion (harmless: network first).
    // An admin session (the gop_admin cookie is Path=/) makes every render per viewer, so to see a final kept offline,
    // sign out of /admin and use the preview link. Promoting or demoting it changes every page's head and Footer: after
    // that deploy is out, run purge-game-cache with tags=league-flip, or cached pages keep the markup they were rendered with.
    'pwa': 'preview',
    // Final-score alerts (NM-0385 Phase 1): a bell beside Share and Watch on a football game that has not finished asks
    // for notifications and follows the game, and the cron pushes the final score once it is in. Needs 'pwa' on too (the
    // push arrives through its service worker).
    // Off until the owner sets it up, in steps: no bell, a 503 from /api/push and no sends while the secrets VAPID_PUBLIC_KEY
    // and VAPID_PRIVATE_KEY are unset (scripts/vapid-keys.mjs makes the pair); with them set a viewer can follow a game,
    // and nothing is sent until WEB_PUSH_SEND is "1", the go-live switch (utils/webPush.ts pushSendingOn). VAPID_SUBJECT
    // (a mailto: or https: contact for the push services) is optional. A follow is a KV key in ESPN_API_CACHE
    // (push:watch:*), deleted once its push is accepted or its subscription is gone, and expiring two days after kickoff.
    'web-push': 'preview',
    // ACC-2026-0297 (CFBE-9): print and image export on the football leaderboards (team, player, usage), the team pages
    // (season and profile) and the Matchup Builder, both leagues. A print stylesheet (no header, breadcrumbs, footer or
    // controls; tables unclipped with their header repeated; a page break between panels; black on white when the
    // viewer's theme is dark), a Print button, and a Download PNG link under each chart panel that draws the panel's
    // canvases with a title and the page URL (utils/chartExport.ts composeChartPng, the WP chart download's helper).
    // Game pages too (football finals, live and pregame; the basketball leagues' live and final pages): the score prints,
    // closed panels print open (All Plays only when opened), both teams' tables print, and a section cut by its menus says so.
    // Public since 2026-12-24 (owner), after printing game pages from Safari on an iPhone simulator (.github/workflows/
    // ios-print.yml: run it after changing the print styles or button). After a flip either way, once that deploy is out, run
    // purge-game-cache with tags=game-completed: final game pages are cached for a year. The boards, team pages and Matchup
    // Builder turn over by themselves within three days (tags=season,team,matchup,nba,wnba,mbb,wbb to not wait).
    // Off: components/PrintExport.astro renders nothing and every surface is byte-for-byte today's.
    'print-export': 'on',
    // ACC-2026-0454: a "Hide columns" menu above every leaderboard's table, football and basketball. A reader unticks the
    // columns they don't want, or hides all and ticks the one they do. The choice is remembered per board in their browser
    // and written to the page's link (?hide=), so a shared link shows the same columns for the visit. Printing follows it.
    // The rank, the name and the sorted column always stay. Client-side only: no read, nothing sent, and the server never
    // reads ?hide= (utils/cacheKey.ts drops it), so a shared link is the board's own cached copy.
    // Public since 2026-12-24 (owner). Turning it off again: the boards are cached (football under `season`, basketball under
    // its league), so run purge-game-cache with tags=season,nba,wnba,mbb,wbb once that deploy is out.
    // Off: components/leaderboards/ColumnPicker.astro renders nothing and every board is byte-for-byte today's.
    'hide-columns': 'on',
    // ACC-2026-0454: the same menu on the tables that aren't leaderboards: Best Games (every league), the football team index,
    // /rankings (today's polls, and the Volatility and GoP vs Polls views) and /nfl/rankings. The column a page is ranked by
    // stays. Inside 'hide-columns', and inside each page's own flag. On promotion: purge-game-cache tags=season,nba,wnba,mbb,wbb.
    // Off: those pages are byte-for-byte today's.
    'hide-columns-more': 'preview',
    // ACC-2026-0614: a footer line on every page and the form it opens, /report-error: which page, which number, what it
    // should be, where to check. It files a `data` post in the feedback forum, marked as a public, unverified report, and
    // asks for no name, address or browser. Limits: 5 posts a minute per IP (DATA_REPORT_RATE), Turnstile, 40 a day for the
    // site. Needs DISCORD_INBOX_WEBHOOK_URL. On promotion: the footer is on every cached page, so it appears as each one
    // turns over; purge-game-cache with tags=league-flip to not wait, and tags=game-completed for finals.
    // Off: no footer line, /report-error is the 404, and every page is byte-for-byte today's.
    'data-error-report': 'preview',
    // The Terms of Use (/terms) and the Privacy Policy (/privacy), with a line in every page's footer linking to both. The
    // privacy page describes an optional feature only while that feature is on for the public.
    //
    // utils/legalPages.ts holds the effective date and mailing address (null: "to be set") and what each optional part
    // depends on. A test fails if this flag is 'on' before both are set. On promotion: the footer is on every cached page, so
    // purge-game-cache with tags=league-flip, and tags=game-completed for finals. Off: both paths are the 404, and every page
    // is byte-for-byte today's.
    'legal-pages': 'preview',
    // ACC-2026-0627: the head coach boards sort both ways, football's and basketball's. A click on the sorted column's heading
    // turns it round (?dir=asc|desc, left out when the column runs its own way), the arrow and aria-sort say which way, and
    // rank 1 and the shading stay with the best value. "Went When Told Kick" opens highest first. The All-Time view is cut
    // after sorting, so turned round it lists the other end.
    // Off: ?dir= is ignored, a second click changes nothing, and every coach board is byte-for-byte today's.
    'coach-sort-dir': 'preview',
    // ACC-2026-0141: admin accounts managed in /admin instead of the owner's script (the spec is in the PR that
    // added this flag). Reviewer accounts live in KV (GOP_ADMIN admin:account:<user>,
    // utils/adminAccounts.ts) beside the ADMIN_ACCOUNTS secret, which keeps the owner and always wins on a name.
    // Not 'off': those reviewers can sign in (sign-in can't wait on a preview cookie), a new one must choose a
    // password first (/admin/password), and the owner gets the Accounts tab (with the preview cookie while
    // 'preview'). 'off' is the kill switch: KV accounts are ignored, the tab and its APIs are gone, and sign-in is
    // byte-for-byte today's. scripts/admin-accounts.ps1 keeps working either way (it never touches admin:account:*).
    'admin-accounts': 'preview',
    // F5 (NM-0065, owner 2026-12-11): one shared processed copy per live game (R2, resources/liveCopy.ts) instead of one
    // per colo's edge cache, and a per-box live cap in the processor (python/app.py live_games_capped: ~25 live football
    // or ~150 other live games on an 8-core box). Infrastructure, not a page: global, never per viewer, so it is 'off' or
    // 'on' and never 'preview'. Off: no R2 read or write, no X-GOP-Live header, today's processor call byte for byte.
    // On since #784 (owner 2026-12-11, NM-0065; R2 rule live-copies-2d clears processed/live/ after 2 days). Roll back: back to 'off' and deploy;
    // the R2 copies under processed/live/ are then never read again. CLAUDE.md "Live shared copy and live cap" has the rest.
    'live-shared-copy': 'on',
    // ACC-2026-0109: one button that opens or closes every panel, in the section nav of the football and basketball game pages and over the
    // football team season page's first panel (components/PanelToggleAll.astro). Off: no button, the pages as they were.
    'panel-toggle-all': 'preview',
    // ACC-2026-0120: a page for each glossary term, /glossary/<slug> (and under each league's header, like /glossary): the
    // definition, the season leaderboards that show it and the terms next to it, with a link to it from the term's entry on
    // /glossary and from the "?" beside a leaderboard column (utils/metricHelp.ts; the NFL boards' own help has no link). The glossary keeps every definition; the slugs are fixed in static/glossary*.json. A definition under 200
    // characters gets a page that search engines are told to skip. On promotion: the sitemap lists the pages by itself.
    // The leaderboards are held up to three days: after a demotion purge tags=season,nba,wnba,mbb,wbb too, or their links lead to the 404.
    // Off: the pages are the 404 and /glossary and the leaderboards are byte-for-byte today's.
    'glossary-term-pages': 'preview',
    // ACC-2026-0458: one stylesheet a page instead of three or four, with the rules no page can match left out. Every page but the
    // finished game page links site-lean.css (46 KB sent becomes 22 KB) and the scoreboards schedule-lean.css (43 KB becomes 15 KB).
    // Nothing should look different. scripts/lean-css.mjs builds both, as it does the game page's sheet ('lean-game-css').
    // Infrastructure, not a page, so it is 'off' or 'on' and never 'preview'; an admin compares with ?flags=lean-site-css:off.
    // Off: the three or four links. On since 2026-12-26. Roll back: back to 'off' and deploy (no purge).
    'lean-site-css': 'on',
    // ACC-2026-0458: a live football game page hears the score, clock and status seconds after ESPN has them, over a
    // WebSocket from the game's Durable Object, on top of its refresh each minute, which goes on alone when the connection
    // can't be made (utils/livePush.ts, resources/liveGame.ts). Global, so 'off' or 'on'. Off: no script on the page and both
    // addresses are the 404. On since 2026-12-27. Roll back: back to 'off' and deploy, leaving LiveGame declared in wrangler.jsonc
    // (CLAUDE.md "Pushed live scores").
    'live-score-push': 'on',
    // ACC-2026-0458: a football final's first two days read one shared processed copy (R2, resources/liveCopy.ts), as a live game does, instead
    // of one per colo's edge cache. The copy is computed again after ten minutes while the game is just over, then every six hours, and a page
    // from it is held until the game settles (two days after kickoff), when the copy kept for good takes over with ESPN's corrections in it.
    // Infrastructure: global, never per viewer, so 'off' or 'on'. Off: no R2 read or write, today's processor call and page cache. The copies sit
    // under processed/live/, which the bucket's rule clears after 2 days. On since 2026-12-26. Roll back: back to 'off' and deploy.
    'recent-final-copy': 'on',
    // ACC-2026-0458: three kinds of work go through Cloudflare Queues, which try again until it is done, instead of running inside someone's
    // request (resources/jobs.ts). Global, so 'off' or 'on', and one switch each, since a queue must be declared in wrangler.jsonc and read
    // before anything is sent to it. Off: it runs as before. Creating the queues and each switch are the owner's yes: CLAUDE.md "Queues
    // for repacks, purges and webhooks". This one: the page purges Cloudflare's rate limit refused. On with the owner's yes, Dec 27, 2026.
    'queue-purges': 'on',
    // ...rebuilding a finished game's kept copy, as above. On with the owner's yes, Dec 30, 2026.
    'queue-repacks': 'on',
    // ...applying Stripe's events, as above. Last of the three: once on, "200 queued" ends Stripe's own retries
    'queue-webhooks': 'off',
} as const satisfies Record<string, FeatureState>;
