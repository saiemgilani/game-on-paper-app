import { renderLocals } from './helpers/renderLocals';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// The NFL lives at explicit pages under src/pages/nfl/ that set the league and
// render the shared route components (review on #229: no middleware rewrite).
// This pins (1) that every league-aware cfb page has an nfl twin, (2) the
// page-side loaders' decisions, and (3) that an nfl page file end to end sets
// locals.league so the shared component renders NFL links and copy.
const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url)).toString());

// No live Data API (test/helpers/networkGuard.ts): the reads left unmocked, the /v1/meta
// ingest stamp among them, get an empty answer and stay on their unversioned keys.
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => fx.team_summaries,
    retrievePlayerSummaries: async () => fx.passing,
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined, // the board's "Last updated" stamp: unknown, no stamp
}));

// fileURLToPath, not .pathname: on Windows the latter is "/C:/..." and join() doubles the drive
const PAGES = fileURLToPath(new URL('../src/pages/', import.meta.url));
function walk(dir: string, prefix = ''): string[] {
    return readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p, `${prefix}${f}/`) : [`${prefix}${f}`];
    });
}

describe('explicit /nfl pages', () => {
    test('every league-aware cfb page has an nfl twin, and nothing else lives under /nfl', () => {
        // pages with no league: admin/api/health/404/sitemap/glossary/changelog,
        // plus the standing explainer pages, which sit alongside the glossary
        // and describe the site rather than a league's slate. The sitemap files
        // (sitemap, sitemap-index, sitemap-players-[key]) cover both leagues from the root.
        // Game on Paper Plus (plus/**) is leagueless too: its export takes the league as a parameter.
        // assets/** answers requests for old content-hashed stylesheets and scripts (utils/assetUrl.ts).
        const leagueless = /^(about|account|admin|api|assets|billing|changelog|glossary|health|methodology|plus|pricing|privacy|report-error|terms|404|sitemap(-[^/.]+)?|nfl|nhl|nba|wnba|mbb|wbb|\[league\])(\/|\.)/;
        // CFB-only, and not the same thing as leagueless: this page IS league
        // -specific, it just has no NFL counterpart -- the CFP projection has
        // no NFL version (yet). Standings are NOT in here: the NFL
        // publishes them per division and /nfl/standings renders them. Nor are
        // the rankings: the NFL has no poll, so /nfl/rankings is GoP's own. Game on
        // Paper Pro (pro/**) and the agents tour (for/**) are college football only.
        // So is the conference ladder
        // (the Power / Group split it ranks within is a college one), and so are the conference hubs it links to.
        // The transfer portal totals and the roster board ('cfb-portal-totals', 'cfb-roster-board') and a team's roster order ('cfb-depth-chart') too: the NFL has neither a portal nor recruiting, and publishes depth charts.
        // Results against roster talent and hometowns ('cfb-talent-results', 'cfb-hometowns') rest on recruiting too; role changes ('cfb-role-changes') read the college usage table, and transfer classes ('cfb-transfer-classes') need a portal. Offense styles ('cfb-team-styles') read the college tendencies table, and unit battles ('cfb-unit-battles') a fit on college games. A season review ('cfb-season-review') reads returning production, which the NFL has none of. The playoff pages ('cfb-playoff-history', 'cfb-bracket-picker', 'cfb-playoff-formats') are the college bracket's, and the schedule swap, bowl eligibility and rank builder ('cfb-schedule-swap', 'cfb-bowl-eligibility', 'cfb-rank-builder') rest on the college ratings, wins and polls. So do win totals, schedule strength and a team's win path ('cfb-win-totals', 'cfb-schedule-strength', 'cfb-win-path'); roster continuity ('cfb-roster-continuity') needs returning production and a portal, and the field matchup ('cfb-field-matchup') ranks the college position rooms. Our lines beside the market's and the records against the spread ('cfb-line-board', 'cfb-betting-record') read the college game lines.
        // Staying in college against entering the NFL draft ('cfb-stay-or-go') is a college player's choice, and the draft, high school, freshman class and honors pages ('cfb-draft-pipeline', 'cfb-high-schools', 'cfb-freshman-classes', 'cfb-honors') are about college players. The head coach pages ('cfb-coach-wins' and its neighbors) rest on college roster talent, and the travel board ('cfb-travel') on a college table. The daily games ('cfb-daily-games') are dealt from the playoff committee's rankings and college player seasons.
        // Availability reports ('cfb-availability') are the college conferences' own; the NFL's injury report is another source.
        const cfbOnly = /^(availability\.|play\.|playoff\.|portal\.|playoff\/|head-coaches\/|travel\.|honors\.|high-schools\.|recruiting\.|draft\.|milestones\.|rivalries\.|records\.|stadiums\.|territory\.|realignment\.|conferences\/paths\.|conferences\/history\.|kneel\.|stay-or-go\.|all-time-roster\.|ballot\.|rankings\/build\.|bowl-eligibility\.|win-totals\.|lines\.|against-the-spread\.|yards\.|schedule-strength\.|continuity\.|field-matchup\.|schedule-swap\.|rosters\.|rooms\.|movers\.|talent\.|hometowns\.|roles\.|transfers\.|styles\.|battles\.|players\/positions\/|team\/\[id\]\/(?:roster|review|wins)\.|conferences\.|conference\/|pro\/|for\/)/;
        const cfb = walk(PAGES).filter((p) => !leagueless.test(p) && !cfbOnly.test(p)).sort();
        // NFL-only: the Next Gen Stats boards ('nfl-ngs'); NGS is the NFL's own player tracking, with no college version.
        // And the playoff picture ('nfl-playoff-picture'): seeds and odds for a seeded bracket. College's playoff.astro
        // is the CFP projection, a different page.
        // And the changelog under the NFL header (ACC-2026-0390): the site has one changelog (leagueless above), which
        // nfl/changelog/** renders from its markdown so an NFL reader keeps the NFL header. Data & Sources is a real twin.
        // Glossary, About and Pricing are the site's pages too, copied under the NFL header (utils/sitePages.ts); the
        // basketball leagues' copies are pages/[league]/ (leagueless above: the root walk is college football's).
        // And the coordinators ('nfl-coordinators'): too few college staffs are known yet.
        const nflOnly = /^(year\/\[year\]\/ngs\/|playoff-picture\.|changelog\/|glossary[./]|about\.|pricing\.|coordinators\.)/;
        const nfl = walk(join(PAGES, 'nfl')).filter((p) => !nflOnly.test(p)).sort();
        expect(nfl).toEqual(cfb);
    });

    test('a page handles every variant its loader can return', () => {
        // Page loaders return {redirect}/{notFound} unions; a page that
        // forgets a branch spreads the marker object into the component and
        // ships an "undefined" page as HTTP 200 (seen on /year/2025junk/teams).
        const loaders = ['leaderboards', 'matchup', 'seasonTeam', 'teamProfile', 'game', 'player', 'compare', 'form', 'league', 'rankings']
            .map(name => `routes/${name}`)
            .concat('features/gameFinder/route', 'features/playoffPicture/basketball/route', 'features/playoffPicture/nfl/route')
            .map((f) => readFileSync(new URL(`../src/${f}.ts`, import.meta.url)).toString()).join('\n');
        const variants: Record<string, string[]> = {};
        for (const m of loaders.matchAll(/export (?:async )?function (\w+)\([\s\S]*?\n\}/g)) {
            variants[m[1]] = ['notFound', 'redirect', 'unavailable'].filter((k) => m[0].includes(`{ ${k}`));
        }
        expect(variants.prepareLeaderboard).toEqual(['notFound', 'redirect']);
        expect(variants.prepareGameFinder).toEqual(['notFound', 'unavailable']);
        expect(variants.preparePlayoffPicture).toContain('unavailable');
        expect(variants.prepareNflPlayoffPicture).toContain('unavailable');
        for (const p of walk(PAGES)) {
            const src = readFileSync(join(PAGES, p)).toString();
            for (const [fn, keys] of Object.entries(variants)) {
                if (!src.includes(`${fn}(`)) continue;
                for (const k of keys) expect(src, `${p} handles '${k}' from ${fn}`).toContain(`'${k}' in r`);
            }
        }
    });

    test('an nfl page sets the league itself (no middleware)', () => {
        for (const p of walk(join(PAGES, 'nfl'))) {
            const src = readFileSync(join(PAGES, 'nfl', p)).toString();
            expect(src, p).toMatch(/'nfl'/);
        }
    });
});

function fakeAstro(path: string, params: Record<string, string>) {
    return { params, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any } as any;
}

describe('leaderboard loaders', () => {
    test('team category: unknown category is a 404, current season redirects, else params', async () => {
        const { prepareTeamCategory } = await import('../src/routes/leaderboards');
        const { CURRENT_YEAR, METRIC_YEAR } = await import('../src/utils/constants');
        expect(prepareTeamCategory(fakeAstro('/nfl/year/2025/teams/bogus', { year: '2025', category: 'bogus' }), 'nfl')).toEqual({ notFound: true });
        // rbsdm-style extras exist for the nfl only
        expect(prepareTeamCategory(fakeAstro('/year/2025/teams/tendencies', { year: '2025', category: 'tendencies' }), 'cfb')).toEqual({ notFound: true });
        const a = fakeAstro(`/nfl/year/${CURRENT_YEAR}/teams/offensive`, { year: `${CURRENT_YEAR}`, category: 'offensive' });
        if (METRIC_YEAR != CURRENT_YEAR) {
            expect(prepareTeamCategory(a, 'nfl')).toEqual({ redirect: `/nfl/year/${METRIC_YEAR}/teams/offensive` });
            expect(a.locals.league).toBe('nfl');
        }
        expect(prepareTeamCategory(fakeAstro('/nfl/year/2025/teams/tendencies?sort=proe', { year: '2025', category: 'tendencies' }), 'nfl'))
            .toEqual({ season: 2025, category: 'tendencies', metric: 'proe' });
        // no ?sort: an NFL-only category defaults to its own first column, not net_adj_epa
        expect(prepareTeamCategory(fakeAstro('/nfl/year/2025/teams/tendencies', { year: '2025', category: 'tendencies' }), 'nfl'))
            .toEqual({ season: 2025, category: 'tendencies', metric: 'pass_rate_off' });
        expect(prepareTeamCategory(fakeAstro('/year/2025/teams/offensive', { year: '2025', category: 'offensive' }), 'cfb'))
            .toEqual({ season: 2025, category: 'offensive', metric: 'adj_off_epa' });
    });

    test('player category and the index pages', async () => {
        const { preparePlayerCategory, prepareLeaderboard } = await import('../src/routes/leaderboards');
        const { CURRENT_YEAR, METRIC_YEAR } = await import('../src/utils/constants');
        expect(preparePlayerCategory(fakeAstro('/year/2025/players/kicking', { year: '2025', category: 'kicking' }), 'cfb')).toEqual({ notFound: true });
        expect(preparePlayerCategory(fakeAstro('/year/2025/players/passing', { year: '2025', category: 'passing' }), 'cfb'))
            .toEqual({ season: 2025, category: 'passing', metric: 'TEPA' });
        if (METRIC_YEAR != CURRENT_YEAR) {
            expect(prepareLeaderboard(fakeAstro(`/nfl/year/${CURRENT_YEAR}/players`, { year: `${CURRENT_YEAR}` }), 'nfl', 'players'))
                .toEqual({ redirect: `/nfl/year/${METRIC_YEAR}/players` });
        }
        expect(prepareLeaderboard(fakeAstro('/year/2024/teams', { year: '2024' }), 'cfb', 'teams')).toEqual({ season: 2024 });
        // a malformed year never reaches the season tables as NaN
        expect(prepareLeaderboard(fakeAstro('/year/2025junk/teams', { year: '2025junk' }), 'cfb', 'teams')).toEqual({ notFound: true });
        expect(preparePlayerCategory(fakeAstro('/nfl/year/abc/players/passing', { year: 'abc', category: 'passing' }), 'nfl')).toEqual({ notFound: true });
    });
});

describe('nfl page file renders the shared component as NFL', () => {
    let container: AstroContainer;
    beforeAll(async () => {
        container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    });

    test('/nfl/year/2025/teams/differential', async () => {
        const { default: Page } = await import('../src/pages/nfl/year/[year]/teams/[category].astro');
        const html = await container.renderToString(Page, {
            params: { year: '2025', category: 'differential' },
            request: new Request('https://gameonpaper.com/nfl/year/2025/teams/differential'),
            locals: renderLocals({}),
        });
        expect(html).toContain('2025 NFL Team Rankings by Net EPA per Play');
        expect(html).toContain('href="/nfl/year/2025/team/14"');
        expect(html).toContain('teamlogos/nfl/500/lar.png');
        expect(html).not.toMatch(/href="\/year\/2025\/team\//);
    }, 60_000);

    test('/year/2025/teams/differential stays college', async () => {
        const { default: Page } = await import('../src/pages/year/[year]/teams/[category].astro');
        const html = await container.renderToString(Page, {
            params: { year: '2025', category: 'differential' },
            request: new Request('https://gameonpaper.com/year/2025/teams/differential'),
            locals: renderLocals({}),
        });
        expect(html).toContain('href="/year/2025/team/14"');
        expect(html).toContain('teamlogos/ncaa/500/14.png');
        expect(html).not.toContain('href="/nfl/');
    }, 60_000);
});
