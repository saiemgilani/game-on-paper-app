import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import { loadGzJson } from './helpers/tables';
import { wpExportTitle } from '../src/utils/chartExport';

// Real, offline /process payloads (fixtures/README.md): CMU at OKST 2016, JAX at CLE 2026.
const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'usage-nfl-401872922.json.gz' } as const;

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function renderHeader(league: 'cfb' | 'nfl', preview: boolean) {
    const game = loadGzJson(FIXTURES[league]);
    const { default: GameHeader } = await import('../src/components/game/GameHeader.astro');
    const html = await container.renderToString(GameHeader, {
        props: { game },
        locals: { league, preview } as App.Locals,
    });
    return { html, game };
}
const h1s = (html: string) => [...html.matchAll(/<h1[\s\S]*?<\/h1>/g)].map((m) => m[0]);

describe('the header text links into the site', () => {
    test('a basketball resolver can leave either side unlinked without falling back to football', async () => {
        const { default: GameTitle } = await import('../src/components/game/GameTitle.astro');
        const game = loadGzJson('pregame-projection.json.gz').pages['401909524'];
        const [home, away] = game.gamepackageJSON.header.competitions[0].competitors.map((c: any) => c.team);
        // The resolver owns both addresses. Even a positive ESPN id can lack a crosswalk.
        const html = await container.renderToString(GameTitle, {
            props: { awayTeam: away, homeTeam: home, league: 'mbb', hrefOf: (team: typeof home) => team.id === home.id ? '/mbb/team/' + home.id : null },
        });
        expect(html).toContain('href="/mbb/team/' + home.id + '"');
        expect(html.match(/<a /g)).toHaveLength(1);
    });

    for (const league of ['cfb', 'nfl'] as const) {
        const prefix = league === 'nfl' ? '/nfl' : '';
        test.each([false, true])(`[${league}] preview %s: both h1s link both teams, Back goes to the live league scoreboard`, async (preview) => {
            const { html, game } = await renderHeader(league, preview);
            const heads = h1s(html);
            expect(heads).toHaveLength(2); // the desktop and the phone header
            for (const h of heads) {
                expect(h).toContain(`href="${prefix}/team/${game.teamInfo.away.id}"`);
                expect(h).toContain(`href="${prefix}/team/${game.teamInfo.home.id}"`);
            }
            // linked, the h1 still reads exactly what the WP chart's export title opens with
            const comps = game.header.competitions[0].competitors;
            const [away, home] = ['away', 'home'].map((side) => comps.find((c: any) => c.homeAway === side));
            for (const h of heads) expect(wpExportTitle(away, home, 'Final')).toBe(`${h.replace(/<[^>]+>/g, '')}: Win Probability (Final)`);
            const back = html.match(/<a\b[^>]*><i class="bi-arrow-left"><\/i>[^<]*<\/a>/g) ?? [];
            expect(back).toHaveLength(2);
            for (const anchor of back) expect(anchor).toContain(`href="${prefix || '/'}"`);
            const desktop = back.find(anchor => anchor.endsWith('</i></a>'));
            expect(desktop).toContain('aria-label="Back to Scoreboard"');
            const phone = back.find(anchor => anchor.endsWith('</i> Scoreboard</a>'));
            expect(phone).toContain('aria-label="Back to Scoreboard"');
        });
        // ESPN marks an unset bowl/playoff slot with a negative id ("-1", "-2") and "TBD";
        // the second case has no "TBD", so it fails if only the abbreviation half guards
        test.each([['-1', 'TBD'], ['-2', 'W12']])(`[${league}] a placeholder side (id %s, %s) stays plain text`, async (id, abbreviation) => {
            const game = structuredClone(loadGzJson(FIXTURES[league]));
            const comps = game.header.competitions[0].competitors;
            const away = comps.find((c: any) => c.homeAway === 'away');
            away.team = { ...away.team, id, abbreviation };
            const { default: GameHeader } = await import('../src/components/game/GameHeader.astro');
            const html = await container.renderToString(GameHeader, {
                props: { game },
                locals: { league } as App.Locals,
            });
            expect(html).not.toContain(`/team/${id}"`);
            for (const h of h1s(html)) expect(h).toContain(`href="${prefix}/team/${game.teamInfo.home.id}"`);
        });
    }
});
