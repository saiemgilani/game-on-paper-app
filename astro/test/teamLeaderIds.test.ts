import { describe, expect, test, vi } from 'vitest';

// The season team page's leaders card builds ESPN headshot and player URLs from its
// leaders' ids. The NFL tables carry nflverse gsis ids, which ESPN answers with a 404,
// so the route resolves them through the crosswalk first. Ids are real: the 2025 Chiefs'
// leaders as the crosswalk answered on 2026-12-03 (/nfl/players/<gsis> 302s to these).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const CROSSWALK: Record<string, string> = { '00-0033873': '3139477', '00-0033923': '3059915', '00-0030506': '15847' };
const resolves: string[] = [];
let resolve = async (g: string): Promise<string | null> => { resolves.push(g); return CROSSWALK[g] ?? null; };
let rows: Record<string, any[]> = {};

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [] }),
    retrievePlayerSummaries: async (_s: number, category: string) => rows[category] ?? [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveSeasonOpponentSplits: async () => null,
    resolveEspnAthleteId: (g: string) => resolve(g),
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Kansas City', name: 'Chiefs', abbreviation: 'KC', color: 'e31837', alternateColor: 'ffb612' }),
}));

const nflRows = () => ({
    passing: [{ player_id: '00-0033873', plays: 600 }, { player_id: '00-0039999', plays: 20 }],
    rushing: [{ player_id: '00-0030506', plays: 40 }, { player_id: '00-0033873', plays: 70 }],
    receiving: [{ player_id: '00-0033923', plays: 110 }],
});
// flags whose own reads would keep a render out of the cache are off, so a no-store here is the leaders' doing
const fakeAstro = (league: string, year = '2025') => {
    const sets: unknown[] = [];
    const headers = new Headers();
    const astro = {
        params: { year, id: '12' },
        locals: { league, flagOverrides: { 'game-set-filter': false, 'season-target-tree': false, 'cfb-projected-schedule': false, 'vs-opponent': false } } as any,
        url: new URL(`https://gameonpaper.com/${league === 'nfl' ? 'nfl/' : ''}year/${year}/team/12`),
        cache: { set: (v: unknown) => { sets.push(v); } },
        response: { headers },
    } as any;
    return { astro, sets, noStore: () => headers.get('Cache-Control') === 'no-store' };
};

describe('leaderEspnIds / leaderAthleteId', () => {
    test('an NFL gsis id becomes its ESPN id; one with no crosswalk row shows no photo; college ids pass through', async () => {
        const { leaderAthleteId, leaderEspnIds } = await import('../src/utils/players');
        resolves.length = 0;
        const out = await leaderEspnIds('nfl', ['00-0033873', '00-0033873', '00-0039999', null, '3139477'], resolve);
        expect(resolves.sort()).toEqual(['00-0033873', '00-0039999']); // distinct gsis ids only
        expect(out).toEqual({ ids: { '00-0033873': '3139477', '00-0039999': null }, failed: false });
        expect(leaderAthleteId('00-0033873', 'nfl', out.ids)).toBe('3139477');
        expect(leaderAthleteId('00-0039999', 'nfl', out.ids)).toBeNull();
        expect(leaderAthleteId('3139477', 'nfl', out.ids)).toBe('3139477');
        expect(leaderAthleteId(4432577, 'cfb', {})).toBe(4432577);
        expect(leaderAthleteId('NA', 'cfb', {})).toBe('NA');
        resolves.length = 0;
        expect(await leaderEspnIds('cfb', ['4432577'], resolve)).toEqual({ ids: {}, failed: false });
        expect(resolves).toEqual([]);
    });

    test('a failed read leaves that id out and says so; the others still resolve', async () => {
        const { leaderEspnIds } = await import('../src/utils/players');
        const flaky = async (g: string) => { if (g === '00-0033923') throw new Error('503'); return CROSSWALK[g] ?? null; };
        expect(await leaderEspnIds('nfl', ['00-0033873', '00-0033923'], flaky)).toEqual({ ids: { '00-0033873': '3139477' }, failed: true });
    });
});

describe('loadSeasonTeam resolves the NFL leaders', () => {
    test('NFL: one read per leader (the top row by plays of each table), cacheable', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        rows = nflRows();
        resolves.length = 0;
        const page = fakeAstro('nfl');
        const out: any = await loadSeasonTeam(page.astro, 'nfl');
        expect(resolves.sort()).toEqual(['00-0033873', '00-0033923']);
        expect(out.leaderEspnIds).toEqual({ '00-0033873': '3139477', '00-0033923': '3059915' });
        expect(page.sets).not.toContain(false);
        expect(page.noStore()).toBe(false);
    });

    test('before 2014 the card shows no photo whatever the id: no crosswalk read', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        rows = nflRows();
        resolves.length = 0;
        const out: any = await loadSeasonTeam(fakeAstro('nfl', '2013').astro, 'nfl');
        expect(resolves).toEqual([]);
        expect(out.leaderEspnIds).toEqual({});
    });

    test('college: no crosswalk read', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        rows = { passing: [{ player_id: 4432577, plays: 400 }] };
        resolves.length = 0;
        const out: any = await loadSeasonTeam(fakeAstro('cfb').astro, 'cfb');
        expect(resolves).toEqual([]);
        expect(out.leaderEspnIds).toEqual({});
    });

    test('a failed crosswalk read keeps the render out of the cache', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        rows = nflRows();
        const before = resolve;
        resolve = async () => { throw new Error('Data API 503'); };
        try {
            const page = fakeAstro('nfl');
            const out: any = await loadSeasonTeam(page.astro, 'nfl');
            expect(out.leaderEspnIds).toEqual({});
            expect(page.sets.at(-1)).toBe(false); // nothing later re-enables the route cache
            expect(page.noStore()).toBe(true);
        } finally { resolve = before; }
    });
});

describe('the NFL team page', () => {
    test('its leaders card carries the resolved ESPN ids end to end, never a gsis id', async () => {
        const { experimental_AstroContainer: AstroContainer } = await import('astro/container');
        const { loadRenderers } = await import('astro:container');
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        const page = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
        rows = nflRows();
        const { default: Page } = await import('../src/pages/nfl/year/[year]/team/[id].astro');
        const html = await page.renderToString(Page, {
            params: { year: '2025', id: '12' }, request: new Request('https://gameonpaper.com/nfl/year/2025/team/12'), locals: {} as App.Locals,
        });
        for (const espn of ['3139477', '3059915']) {
            expect(html).toContain(`/i/headshots/nfl/players/full/${espn}.png`);
            expect(html).toContain(`https://www.espn.com/nfl/player/_/id/${espn}`);
        }
        // the passing AND the rushing leader are 00-0033873: two cards, one id, so the template picks the same top-by-plays rows the route resolved
        expect(html.match(/headshots\/nfl\/players\/full\/3139477\.png/g)).toHaveLength(2);
        expect(html).not.toContain('nophoto.png');
        expect(html).not.toContain('src="/assets/img/fallback/player.svg"');
        expect(html).not.toMatch(/headshots\/nfl\/players\/full\/\d{2}-\d{7}|player\/_\/id\/\d{2}-\d{7}/);
    });
});

describe('the leaders card', () => {
    test('renders the ESPN id in the headshot and the ESPN link, never the gsis id', async () => {
        const { experimental_AstroContainer: AstroContainer } = await import('astro/container');
        const { default: TeamPlayerCard } = await import('../src/components/team/TeamPlayerCard.astro');
        const { leaderAthleteId } = await import('../src/utils/players');
        const ids = { '00-0033873': '3139477', '00-0039999': null };
        const container = await AstroContainer.create();
        const card = (locals: Record<string, unknown>) => container.renderToString(TeamPlayerCard, {
            props: {
                team: { id: '12', location: 'Kansas City', name: 'Chiefs', displayName: 'Kansas City Chiefs' },
                season: '2025',
                players: [
                    { playerId: leaderAthleteId('00-0033873', 'nfl', ids), name: 'Patrick Mahomes', title: 'Passing', subtitle: '' },
                    { playerId: leaderAthleteId('00-0039999', 'nfl', ids), name: 'Nobody', title: 'Rushing', subtitle: '' },
                ],
            },
            locals: { league: 'nfl', ...locals } as any,
        });
        const html = await card({});
        expect(html).toContain('/i/headshots/nfl/players/full/3139477.png');
        expect(html).toContain('https://www.espn.com/nfl/player/_/id/3139477');
        // 'image-fallback' (ACC-2026-0153, on): the no-photo stand-in is the site's grey silhouette, not ESPN's nophoto
        expect(html).toContain('/assets/img/fallback/player.svg');
        expect(html).not.toContain('/i/headshots/nophoto.png');
        // overridden off, the stand-in is ESPN's nophoto again
        const off = await card({ flagOverrides: { 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false } });
        expect(off).toContain('/i/headshots/nophoto.png');
        expect(off).not.toContain('/assets/img/fallback/player.svg');
        expect(html).not.toMatch(/00-00\d{5}/);
        // both headshots (the player's and the no-photo stand-in) reserve ESPN's 150x109 box, and the logo its 50x50, so
        // nothing under them shifts when they load
        const imgs = [...html.matchAll(/<img [^>]*>/g)].map((m) => m[0]);
        // each attribute on its own, in whatever order the serializer writes them
        const size = (img: string | undefined) => ({ width: img?.match(/ width="([^"]*)"/)?.[1], height: img?.match(/ height="([^"]*)"/)?.[1] });
        const shots = imgs.filter((i) => i.includes('/i/headshots/') || i.includes('/assets/img/fallback/player.svg'));
        expect(shots).toHaveLength(2);
        for (const i of shots) expect(size(i)).toEqual({ width: '150', height: '109' });
        expect(size(imgs.find((i) => i.includes('/i/teamlogos/')))).toEqual({ width: '50', height: '50' });
    });
});
