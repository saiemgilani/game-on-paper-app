// CFBE-2: with 'cfb-matchup-builder-v2' off, the CFB Matchup Builder renders byte for byte as main's. The snapshots in
// __matchup_v2_byte_identity__/ were written by main's code (96d5d458f), before the flag existed, from the real 2024
// team_summaries rows in fixtures/cfb-summaries-2024.json (Ohio State hosting Notre Dame);
// rewritten since only for the radar charts' loading slot, which reserves their height for every viewer;
// this file imports nothing the change added under src/, so it runs unchanged on both. A `site` in the props (the
// flag's selector) must change nothing while the flag is off.
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { normalizeAstroSnapshot } from './helpers/normalizeAstroSnapshot';

const reads = vi.hoisted(() => ({ ratings: 0 }));
vi.mock('../src/resources/sdv', async (orig) => {
    const { team_summaries } = await import('./fixtures/cfb-summaries-2024.json');
    return {
        ...(await orig<typeof import('../src/resources/sdv')>()),
        retrieveTeamSummaries: async ({ team_id }: { team_id: string | number }) => team_summaries.filter((r: any) => String(r.team_id) === String(team_id)),
        retrieveTeamSeasonInformation: async () => null,
        retrieveMatchupHistory: async () => [],
        retrieveCfbRatings: async () => { reads.ratings++; return []; },
    };
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const render = async (homeTeamId: string, awayTeamId: string, extra: Record<string, unknown>, locals: Record<string, unknown>) => {
    const { default: MatchupRoute } = await import('../src/components/routes/MatchupRoute.astro');
    return normalizeAstroSnapshot(await container.renderToString(MatchupRoute, {
        props: { league: 'cfb', awaySeason: '2024', awayTeamId, homeSeason: '2024', homeTeamId, ...extra },
        request: new Request('https://gameonpaper.com/game/matchup'),
        locals: { league: 'cfb', ...locals } as any,
    }));
};

test('the saved matchup HTML compares identically with mixed Windows script line endings', () => {
    const html = readFileSync(new URL('./__matchup_v2_byte_identity__/osu-nd.html', import.meta.url), 'utf8');
    const lf = html.replace(/\r\n/g, '\n');
    const mixed = lf.replaceAll('\n', '\r\n').replace('\r\n', '\r');
    expect(normalizeAstroSnapshot(mixed)).toBe(lf);
});

describe("CFB Matchup Builder with 'cfb-matchup-builder-v2' off renders as main", () => {
    for (const [name, home, away] of [['osu-nd', '194', '87']] as const) {
        test(`${name}: public viewer, preview viewer with the override off, and a site in the URL`, async () => {
            const off = { 'task-navigation': false, 'cfb-portal-totals': false, 'cfb-availability': false, 'data-error-report': false, 'legal-pages': false, 'compact-view': false, 'cfb-matchup-builder-v2': false, 'matchup-notes-below': false, 'print-export': false, 'champions': false, 'season-finder-v2': false, 'team-season-finder': false, 'league-multiples': false };
            // the notes' move is public ('matchup-notes-below'), so the page as it was turns it off by override
            const before = { preview: false, flagOverrides: { ...FOOTBALL_DEC22_OFF, 'matchup-notes-below': false } };
            const pub = await render(home, away, {}, before);
            await expect(pub).toMatchFileSnapshot(`__matchup_v2_byte_identity__/${name}.html`);
            expect(await render(home, away, { site: 'home' }, before)).toBe(pub);
            // a preview viewer sees other preview flags in the layout, so it has a snapshot of its own
            await expect(await render(home, away, { site: 'away' }, { preview: true, flagOverrides: off })).toMatchFileSnapshot(`__matchup_v2_byte_identity__/${name}-preview.html`);
            expect(reads.ratings).toBe(0);
        }, 60_000);
    }
});
