import type { FeatureState } from '../types';

export const subscriptions = {
    // SEO for the Plus-gated boards (owner, 2026-12-11: plan option B): once 'gop-plus' is on, a reader without Plus on a
    // Plus team board, an all-time board or a Usage board gets the page with its first PLUS_TEASER_ROWS rows and the Plus card in place
    // of the rest (utils/plus.ts plusTeaserPage, components/plus/PlusTeaser.astro), marked isAccessibleForFree: false,
    // instead of the 302 to /pricing#plus, and the sitemap keeps those URLs. Off: the 302 as before, and nothing renders
    // differently. It changes nothing while 'gop-plus' is off. Turn both on in one change: docs/plus-search-plan.md.
    'plus-teasers': 'preview',
    // Game on Paper Pro: /pro/** (the paid player profiles, portal board and their
    // files), /pricing, the "Pro profile" link on the free player page and the
    // header's Pro entry. Gated in middleware like 'nfl': without the preview cookie
    // every one of those paths is the site's 404. Behind the flag, /pro/** also
    // needs a live entitlement (utils/pro.ts, resources/pro.ts) except login,
    // auth, logout and methodology. Promote to 'on' at launch.
    'pro': 'preview',
    // The Pro odds board (/pro/odds, ACC-2026-0066): every book's moneyline per upcoming game, its hold and no-vig fair %,
    // the consensus and the best price per side, read from gop-pro odds.py's pro/odds/odds.json. Inside 'pro' (and its
    // entitlement); off, the page is the site's 404 and ProNav has no Odds link. Promote once reviewed.
    'pro-odds': 'preview',
    // Men's college basketball in Game on Paper Pro (/pro/mbb/**, ACC-2026-0369): the transfer portal board, player
    // profiles and roster reports, on wins above replacement with no dollar figures, plus their PDF and CSV downloads.
    // The files are gop-pro's pro/mbb/<season>/ in the private bucket. Inside 'pro' and its entitlement: the board is the
    // Portal add-on, roster reports are Pro and Program, profiles are every tier's (utils/pro.ts). Off: those paths are
    // the site's 404, and ProNav and /pro/methodology are as before. Promote after the owner's first publish (NM-0390).
    'pro-mbb': 'preview',
    // ACC-2026-0541: /pro/mbb/staff, a college staff's sheets for one game: a scouting report on the opponent, a pregame
    // sheet, a postgame sheet and a rotation builder, all from the tables the free pages read. Pro and Program tiers, inside
    // 'pro-mbb' and 'mbb'. Off: the path is the site's 404 and ProNav's row is as before.
    'pro-mbb-staff': 'preview',
    // The same workspace on the women's tables, /pro/wbb/staff: Pro and Program, inside 'pro' and 'wbb' (not 'pro-mbb', the men's
    // section). Off: everything under /pro/wbb is the site's 404 and ProNav's league row is as before.
    'pro-wbb-staff': 'preview',
    // One team's view of the football Portal Board (/pro/portal/match, ACC-2026-0480): its open spots by position, the
    // available players in the order they are most likely to pick it, their expected plays there, and the same saved
    // board. Read from gop-pro match.py's pro/<season>/portal/match/. Inside 'pro' and the Portal add-on. Off: the page
    // is the site's 404 and ProNav and /pro/methodology are as before. Promote after the owner's yes (ACC-2026-0273).
    'pro-portal-match': 'preview',
    // One football player's transfer fit report (/pro/fit and /pro/fit/<id>, ACC-2026-0482): the ten schools the player is
    // most likely to pick, the reasons, and what the player could expect to play there. Read from gop-pro fit.py's
    // pro/<season>/fit/. Inside 'pro' and the Portal add-on, as the men's basketball one is. Off: both pages are the site's 404 and ProNav and
    // /pro/methodology are as before. Promote after the owner's yes and the first upload.
    'pro-football-fit': 'preview',
    // The men's portal by school (ACC-2026-0466): /pro/mbb/classes, every school's arrivals and departures on a map and in a
    // table, and an "in the portal" box on the /pro/mbb search. Both read files the section has already. Inside 'pro-mbb';
    // the page also needs the Portal add-on. Off: the page is the site's 404, the search has no box and ignores ?portal=,
    // and ProNav and /pro/methodology are as before. Promote after the owner's yes (ACC-2026-0273).
    'pro-mbb-portal-views': 'preview',
    // The football roster budget (/pro/budget, ACC-2026-0476): an amount split by position beside the usual shares of school
    // pay, how many players it covers, and what strong rooms have been worth. Read from gop-pro budget.py's
    // pro/<season>/budget.json. Pro and Program tiers, inside 'pro'. Off: the page is the site's 404 and ProNav and
    // /pro/methodology are as before. Promote after the owner's yes and counsel's answer on pay figures (NM-0116).
    'pro-budget': 'preview',
    // Play Finder (/pro/plays, ACC-2026-0373 step 6): every play of one college or NFL team's season, filtered by opponent, down,
    // distance, field position, score, play type, player and result, each with a link to its game. One bounded read of the Data
    // API a search (features/playFinder/data.ts). Any Pro tier, inside 'pro'. Off: the page is the site's 404 and ProNav is as
    // before. Promote after the load test passes on production (docs/play-finder-load-test.md) and the owner's yes.
    'play-finder': 'preview',
    // Game on Paper Plus, the consumer tier (utils/plus.ts, resources/plus.ts): /plus/** (the subscriber page, the
    // game page's CSV exports, the saved-teams API and the fourth-down decision history), the Plus card on /pricing,
    // the game header's "Download CSV" line, and "My teams" on the CFB and NFL scoreboards (localStorage, synced to KV
    // for a subscriber). A `plus` entitlement row is written from /admin like Pro's and signs in through /pro/login;
    // every Pro tier includes Plus, and a Plus row opens nothing under /pro. Gated in middleware like 'pro': off,
    // /plus/** is the site's 404, the admin form has no `plus` tier and every page is today's. On, Plus also gates
    // some public pages (utils/plus.ts isPlusGatedPage: the Drive Efficiency, Deserved Wins and Position Defense team
    // boards, the college and NFL Turnover Luck boards and the NFL Situational board, the stat search, the all-time boards, and chart builder URLs plotting an advanced efficiency stat or players):
    // no entitlement goes to the Plus card on /pricing, and those
    // pages leave Workers Caching and the sitemap. The gate needs no purge: once on, gated pages bypass Workers Caching
    // (cacheKey.ts skipsCache), so a free copy cached before the flip is never served. It holds once the rollout reaches
    // 100%; isolates still on the old version keep serving free copies until then. Then purge PAGE_CACHE_TAG once at 100%
    // (required): cached free pages pick up the Plus entry points (the CSV line, "My teams", the builder's Plus marker),
    // and no free page cached before the flip that isn't gated itself (a builder URL from before #726) outlives it; the
    // basketball player, compare and leaderboards pages cached with the full depth layer drop it (Impact turns BPM alone, #747, NM-0374), and the
    // changelog gains the basketball Plus note (ContentPage.astro plusBasketball; also purge after a basketball league or part flag changes). Rolling
    // back to 'preview' needs the same purge: cached free compare and player pages link to /pricing#plus, which 'pro' in
    // preview closes to the public.
    'gop-plus': 'preview',
    // The gold GP+ shield (Jack's pick, S3 of the gold-badge mockups, 2026-12-13) as the Header logo, on every page, for a
    // browser signed into Plus. A render for a Plus viewer draws it outright; any other render, which may be cached for
    // everyone, draws the blue shield and a few bytes of inline script that swap in the gold one before the first paint
    // when the browser holds the Plus hint (localStorage gop:plus, kept current by Plus renders, /account and sign-out:
    // utils/plusLogo.ts). A Pro tier counts (it includes Plus). The server-drawn shield and the hint it keeps need 'gop-plus'
    // on for the request too: without it every viewer gets the same page (the swap script). Off: the Header is byte for byte today's. Promoting it changes every page's Header: after that
    // deploy, purge with tags=league-flip, or cached pages keep the blue shield with no swap until they expire.
    'plus-gold-logo': 'preview',
    // Starred basketball players kept on a Plus account, so they show in every browser the reader signs in on
    // (/plus/api/players/<league>, ACC-2026-0509). Off, stars stay in the browser they were made in.
    'starred-players-sync': 'preview',
    // Alerts for a followed team or player, a Plus feature (utils/followAlerts.ts, ACC-2026-0612): injury status changes, big
    // moves in our ratings and new season highs, each ticked by the reader on a team or player page and listed on /plus. Off,
    // the pages and the hourly check do nothing. On or in preview, nothing is sent until FOLLOW_ALERTS_SEND is "1".
    'follow-alerts': 'preview',
    // The NFL's copy of /pricing (/nfl/pricing, ACC-2026-0390): on, the NFL's Plus links and the Plus gate send an NFL
    // reader there, under the NFL header. Off: /nfl/pricing is the site's 404 and those links go to /pricing. The
    // owner held the pricing pages back (2026-12-14); the NFL's glossary and about copies are live.
    'nfl-site-pricing': 'preview',
} as const satisfies Record<string, FeatureState>;
