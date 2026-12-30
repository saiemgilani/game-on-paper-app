import type { FlagName } from '../registry';
import type { FlagEvidence } from './shared';

export const subscriptions = {
    'nfl-site-pricing': {
        leagues: ['nfl'], routes: ['/nfl/pricing'], reads: [], sources: ['static: utils/plus.ts, utils/pro.ts'], requires: ['gop-plus'],
        // off, the route is the 404; on, it renders the pricing page's Plus card
        selector: '#plus', prs: [853],
    },
    'plus-teasers': {
        // the teaser renders only for a reader without Plus once 'gop-plus' is on: a preview viewer gets it on a Plus board
        leagues: ['cfb', 'nfl'], routes: ['/year/2025/teams/turnover-luck', '/all-time/players/passing', '/nfl/year/2025/teams/situational'],
        reads: [], sources: ["no read of its own: the boards' reads (team_summaries, the Plus boards' tables, the all-time read)"],
        requires: ['gop-plus'], gates: ['owner-decision'], prs: [770],
        todo: "SEO plan option B (owner, 2026-12-11): promote with 'gop-plus'. After the flip, check a gated board as anonymous answers 200 with #plus-teaser and the sitemap lists it",
    },
    'plus-gold-logo': {
        // the gold shield shows only in a browser signed into Plus; the job's sampled pages are read without the hint, so
        // they show the blue shield and the swap script, which is what a reader without Plus gets (a game page has its own header, GameHeader, with no site logo)
        leagues: ['site'], routes: ['/', '/teams'], reads: [],
        sources: ['static: /assets/img/favicon-plus.svg', 'localStorage: gop:plus (the Plus hint, utils/plusLogo.ts)'],
        gates: ['owner-decision'], prs: [844],
        todo: 'before promotion: sign into Plus on a phone and a desktop browser, check the gold shield on a cached page and '
            + 'on /plus, then sign out and check it turns blue; after the promoting deploy, purge-game-cache tags=league-flip',
    },
    'starred-players-sync': {
        // the page renders one line and the script; the list itself moves between the browser and KV after a sign-in
        leagues: ['nba', 'wnba', 'mbb', 'wbb'], routes: ['/nba/players', '/nba/players/1629008'], reads: [],
        sources: ["the viewer's own localStorage", 'SESSION KV plus:players:<email>:<league> (Plus viewers)'],
        requires: ['gop-plus', 'bball-starred-players'], prs: [1073],
        todo: 'before promotion: star a player signed into Plus in one browser, open the same page signed in on another, and check the star is there',
    },
    'follow-alerts': {
        // the control is the same for every reader; the choices and the sending are behind a Plus sign-in and a switch
        leagues: ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'], routes: ['/team/228', '/nfl/team/21', '/nba/team/1610612738', '/nba/players/1629008'], reads: [],
        sources: ['SESSION KV plus:alerts:<email> (Plus viewers)', 'KV: ESPN_API_CACHE push:follow-state (what the last check saw)',
            'the hourly check: espn_injuries, player_crosswalk, ratings_weekly, player games and player_box',
            'secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY; FOLLOW_ALERTS_SEND (go-live switch)'],
        requires: ['gop-plus', 'web-push', 'pwa'], gates: ['owner-decision'], prs: [1073],
        todo: 'before promotion: signed into Plus on a phone, follow a team and a player, set FOLLOW_ALERTS_SEND=1 with WEB_PUSH_SEND=1, '
            + 'and see an injury status change arrive once; the Plus card names the alerts, so the switch goes on with the flag',
    },
    'pro': {
        // PricingRoute and the Pro report pages make no direct Data API reads.
        // proObject in resources/pro.ts loads precomputed reports after checking access.
        leagues: ['cfb'], routes: ['/pricing'], reads: [],
        sources: [
            'KV: pro:ent and pro:board',
            'R2: PRO_BUCKET pro/<season>/{players,teams,rosters}/{index,<id>}.json and player/team PDFs',
            'R2: pro/<season>/positions/<unit>.json, portal/board.json and .csv, market/market.json',
            'R2: pro/roles/index.json, pro/roles/<kind>/<key>.json and pro/odds/odds.json',
        ], gates: ['owner-decision'], prs: [381],
        todo: 'Needs a page for the Pro terms first, linked from its checkout. Pricing verifies the public offer only. Verify the current reports and downloads with a Pro entitlement before promotion.',
    },
    'pro-odds': {
        leagues: ['site'], routes: ['/pro/odds'], reads: [], sources: ['R2: pro/odds/odds.json (gop-pro odds.py)'],
        requires: ['pro'], prs: [516], todo: 'needs a Pro entitlement to render: measured when the evidence job\'s test customer (the JOURNEY_KEY secret) holds a Pro tier; otherwise the preview cookie alone is redirected to /pricing, which the job leaves not measured',
    },
    'pro-mbb': {
        leagues: ['site'], routes: ['/pro/mbb', '/pro/mbb/portal', '/pro/mbb/rosters', '/pro/methodology'], reads: [],
        sources: [
            'R2: pro/mbb/<season>/portal/board.json and .csv (gop-pro mbb/export.py)',
            'R2: pro/mbb/<season>/{players,rosters}/{index,<id>}.json and their PDFs',
            // paid only, men and women: never on an Evidence routes line, whose screenshots are public (ACC-2026-0461)
            'R2: pro/mbb/impact/{index,<league>/<season>,<league>/<season>-moves}.json (gop-pro mbb/impact.py), on /pro/mbb/impact',
            'R2: pro/mbb/builder/{index,<season>}.json (gop-pro mbb/strength.py), on /pro/mbb/builder and /pro/mbb/fit',
            'KV: pro:ent and pro:board-mbb',
        ],
        requires: ['pro'], gates: ['owner-decision'], prs: [943],
        todo: 'before promotion: the first publish of pro/mbb/ (NM-0390) and the owner\'s walkthrough with a Pro entitlement holding the '
            + 'Portal add-on; the preview cookie alone is redirected to /pricing, which the job leaves not measured',
    },
    'pro-mbb-staff': {
        leagues: ['site'], routes: ['/pro/mbb/staff'],
        reads: ['mbb/schedule', 'mbb/team_season_rates', 'mbb/team_strength', 'mbb/game_team_rates', 'mbb/player_box', 'mbb/team_shot_zones', 'mbb/lineup_seasons', 'mbb/player_value', 'mbb/rated_priors'],
        requires: ['pro', 'pro-mbb', 'mbb'], prs: [1064],
        todo: 'needs a Pro entitlement to render: measured when the evidence job\'s test customer (the JOURNEY_KEY secret) holds a Pro tier; otherwise the preview cookie alone is redirected to /pricing, which the job leaves not measured',
    },
    'pro-wbb-staff': {
        leagues: ['site'], routes: ['/pro/wbb/staff'],
        reads: ['wbb/schedule', 'wbb/team_season_rates', 'wbb/team_strength', 'wbb/game_team_rates', 'wbb/player_box', 'wbb/team_shot_zones', 'wbb/lineup_seasons', 'wbb/player_value', 'wbb/rated_priors'],
        requires: ['pro', 'wbb'], prs: [1081],
        todo: 'needs a Pro entitlement to render: measured when the evidence job\'s test customer (the JOURNEY_KEY secret) holds a Pro tier; otherwise the preview cookie alone is redirected to /pricing, which the job leaves not measured',
    },
    'pro-portal-match': {
        // paid numbers: never on an Evidence routes line, whose screenshots are public
        leagues: ['cfb'], routes: ['/pro/portal/match'], reads: [],
        sources: ['R2: pro/<season>/portal/match/{teams,<team id>}.json (gop-pro match.py) and portal/board.json', 'KV: pro:ent and pro:board'],
        requires: ['pro'], gates: ['owner-decision'], privateShots: true, prs: [1080],
        todo: 'before promotion: the portal source terms (ACC-2026-0273), the first publish of portal/match/ and a walkthrough with a '
            + 'Pro entitlement holding the Portal add-on; the preview cookie alone is redirected to /pricing',
    },
    'pro-football-fit': {
        // paid numbers: never on an Evidence routes line, whose screenshots are public
        leagues: ['cfb'], routes: ['/pro/fit'], reads: [],
        sources: ['R2: pro/<season>/fit/{index,<ESPN id>}.json (gop-pro fit.py site)', 'KV: pro:ent'],
        requires: ['pro'], gates: ['owner-decision'], privateShots: true, prs: [1219],
        todo: 'before promotion: the first upload of fit/ and a walkthrough with a Pro entitlement holding the Portal add-on; the '
            + 'preview cookie alone is redirected to /pricing',
    },
    'pro-mbb-portal-views': {
        // paid numbers: never on an Evidence routes line, whose screenshots are public
        leagues: ['site'], routes: ['/pro/mbb/classes', '/pro/mbb'], reads: [],
        sources: ['R2: pro/mbb/<season>/portal/board.json and players/index.json (gop-pro export mbb)', 'static/mbb-campuses.json (python/tools/build_mbb_campuses.py)'],
        requires: ['pro', 'pro-mbb'], gates: ['owner-decision'], privateShots: true, prs: [1083],
        todo: 'before promotion: the portal source terms (ACC-2026-0273), the first publish of pro/mbb/ and a walkthrough with a '
            + 'Pro entitlement holding the Portal add-on; the preview cookie alone is redirected to /pricing',
    },
    'pro-budget': {
        // paid numbers: never on an Evidence routes line, whose screenshots are public
        leagues: ['cfb'], routes: ['/pro/budget'], reads: [],
        sources: ['R2: pro/<season>/budget.json (gop-pro budget.py)', 'KV: pro:ent'],
        requires: ['pro'], gates: ['owner-decision'], privateShots: true, prs: [1087],
        todo: 'before promotion: counsel on pay figures (NM-0116), the first publish of budget.json and a walkthrough with a Pro '
            + 'entitlement; the preview cookie alone is redirected to /pricing',
    },
    'play-finder': {
        // a team and a season, so the card shows an answer and not the bare form
        leagues: ['cfb', 'nfl'], routes: ['/pro/plays?team=61&season=2025', '/pro/plays?league=nfl&team=9&season=2025&down=3'],
        reads: ['cfb/pbp?season={season}', 'nfl/espn_pbp?season={season}'], sources: ['Data API: GraphQL games and their plays', 'KV: pro:ent'],
        // #993 is where its rate limit and its kind of read come from: replace it with this page's own PR when that opens
        requires: ['pro'], gates: ['owner-decision'], privateShots: true, prs: [993],
        todo: 'before promotion: the load test (docs/play-finder-load-test.md) and a walkthrough with a Pro entitlement; the preview '
            + 'cookie alone is redirected to /pricing',
    },
    'gop-plus': {
        // Check the leaderboard itself on both boards. Guests see five rows with a teaser, subscribers see the full table.
        // (one board stands for the three college and two NFL boards; a card names at most 4 routes)
        leagues: ['cfb', 'nfl'], routes: ['/pricing', '/year/2025/teams/deserved-wins', '/search/seasons', '/all-time/players/passing'],
        selectors: { '/year/2025/teams/deserved-wins': 'table.table-responsive', '/all-time/players/passing': 'table.table-responsive' },
        reads: [], sources: ['KV: saved teams', 'the game page\'s payload (CSV export)'],
        gates: ['owner-decision'], prs: [541, 720, 721],
        todo: "goes on with 'legal-pages' or after it (the checkout links the terms). Promoting this also opens the NFL fourth-down view ('nfl-fourth-down', on since #742), which no card checks: look at /plus/fourth-downs?league=nfl&season=2025 with a Plus session first (the nightly journey's test customer has one)",
    },
} satisfies Partial<Record<FlagName, FlagEvidence>>;
