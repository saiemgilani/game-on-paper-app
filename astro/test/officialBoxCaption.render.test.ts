import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import { officialTeamBox } from '../src/utils/officialBox';
import { locals } from './helpers/tables';

// The Team Stats "Box Score" caption ('official-team-box'): ESPN's college box counts a sack as
// a rush, so its rushes and rush yards sit apart from the advanced box's (which counts it as a
// dropback); the caption says so for CFB. The NFL box keeps sacks out of rushing.
// Fixture: fixtures/official-box-2026.json.gz, real 2026 boxes (cfb 401856889, nfl 401873054).
const FX: Record<string, any> = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/official-box-2026.json.gz', import.meta.url))).toString());

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const caption = async (league: 'cfb' | 'nfl', key: string) => {
    const box = FX[key];
    const teamIds = box.espn_team.map((r: any) => r.team_id);
    const { default: SituationalSection } = await import('../src/components/game/metrics/SituationalSection.svelte');
    const html = await container.renderToString(SituationalSection as any, {
        props: { season: 2026, advBoxScoreSpans: { all: box }, league, percentiles: [], teamIds, officialTeam: officialTeamBox(box, teamIds, league, 2026) },
        locals: locals(league),
    });
    return [...html.matchAll(/<caption[^>]*>([^<]*)<\/caption>/g)].map((m) => m[1].replace(/&#39;|&#x27;/g, "'"))
        .filter((c) => c.startsWith("From ESPN's box score"));
};

describe('the official Box Score caption', () => {
    test('CFB: says ESPN counts sacks as rushes', async () => {
        const [c] = await caption('cfb', 'cfb_401856889');
        expect(c).toMatch(/^From ESPN's box score, which counts sacks as rushes\.( \*Counted from the play-by-play, where a sack is a dropback, not a rush\.)?$/);
    });
    test('NFL: no sack clause (its box keeps sacks out of rushing)', async () => {
        const [c] = await caption('nfl', 'nfl_401873054');
        expect(c).toMatch(/^From ESPN's box score\.( \*Counted from the play-by-play\.)?$/);
    });
});
