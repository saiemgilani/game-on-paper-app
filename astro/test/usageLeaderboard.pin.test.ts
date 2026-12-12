import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

// USAGE-LB: what needs module state of its own (usageLeaderboard.render.test.ts has the rest): /v1/meta answering a
// usage_players stamp (meta is memoised per isolate), and a season whose metrics are not out yet (METRIC_YEAR 2025).
const NFL = loadGzJson('usage-board-nfl-2025.json.gz') as { usage_players: any[] };
const STAMP = '2026-12-10T12:00:00Z';
const seen: URL[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response(JSON.stringify({ datasets: { 'nfl.usage_players': STAMP } }), { status: 200 });
        const u = new URL(String(url));
        seen.push(u);
        return new Response(JSON.stringify({ data: NFL.usage_players.slice(0, Number(u.searchParams.get('limit'))), next: null }), { status: 200 });
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2025 }));
vi.setConfig({ testTimeout: 60_000 });

test('pinned to the usage_players ingest stamp, and the page shows it', async () => {
    const { prepareUsageRead } = await import('../src/routes/leaderboards');
    const astro = { cache: { set: vi.fn() }, response: { headers: new Headers() }, locals: {} } as any;
    const { rows, pin } = await prepareUsageRead(astro, 'nfl', 2025, 'touch_share');
    expect(rows).toHaveLength(150);
    expect(pin).toMatchObject({ version: STAMP, held: true });
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import('../src/components/leaderboards/UsageLeaderboardPage.astro');
    const html = await container.renderToString(Page, { props: { season: 2025, metric: 'touch_share', rows, pin },
        request: new Request('https://gameonpaper.com/nfl/year/2025/players/usage'), locals: { league: 'nfl' } as any });
    expect(html).toContain(STAMP);
});

test('the current season before its metrics: the redirect keeps ?sort=', async () => {
    const { preparePlayerCategory } = await import('../src/routes/leaderboards');
    const { CURRENT_YEAR } = await import('../src/utils/constants');
    expect(CURRENT_YEAR).not.toBe(2025);
    const astro = (category: string) => ({ params: { year: String(CURRENT_YEAR), category }, url: new URL(`https://gameonpaper.com/nfl/year/${CURRENT_YEAR}/players/${category}?sort=rz_touches`),
        locals: { league: 'nfl', flagOverrides: { 'usage-leaderboard': true } } }) as any;
    expect(preparePlayerCategory(astro('usage'), 'nfl')).toEqual({ redirect: '/nfl/year/2025/players/usage?sort=rz_touches' });
    // the other boards' redirect is unchanged
    expect(preparePlayerCategory(astro('rushing'), 'nfl')).toEqual({ redirect: '/nfl/year/2025/players/rushing' });
});
