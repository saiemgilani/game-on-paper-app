import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// 'nfl-live-cpoe' on a real game, Jaguars at Browns (usage-nfl-401872922). The fixture predates the estimate, so the rows
// get the values the service computes for that game, which python/tests/test_play_text_cpoe.py pins.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const GAME = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/usage-nfl-401872922.json.gz', import.meta.url))).toString());
const ESTIMATES: Record<string, object> = {
    'Trevor Lawrence': { CPOE_est: 0.1369, CPOE_est_att: 23 },
    'Deshaun Watson': { CPOE_est: 0.0773, CPOE_est_att: 21 },
};

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });
const render = async (on: boolean, extra: object = {}, estimates = ESTIMATES, league = 'nfl') => {
    const { default: Section } = await import('../src/components/game/metrics/TeamPlayerStats.astro');
    const pass = GAME.advBoxScore.pass.map((r: any) => ({ ...r, ...estimates[r.passer_player_name], ...extra }));
    return container.renderToString(Section, {
        props: { box: { ...GAME.advBoxScore, pass }, plays: GAME.plays, teamId: 30, season: 2026, league: league as 'nfl' },
        locals: { league, flagOverrides: { 'nfl-live-cpoe': on } } as any,
    });
};
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe("a passer's estimated CPOE", () => {
    test('follows xQBR on the passing line, marked as an estimate, with a note', async () => {
        const html = await render(true);
        expect(text(html)).toMatch(/xQBR, \+13\.7 CPOE \(est\.\)/);
        expect(html).toMatch(/<span data-flag="nfl-live-cpoe" title="[^"]*estimated from the play text[^"]*">/);
    });

    test('below expected reads as a minus, without a plus sign', async () => {
        expect(text(await render(true, { CPOE_est: -0.0281 }))).toContain(', -2.8 CPOE (est.)');
    });

    test('is left out under 10 scored throws, and where the box has its own CPOE', async () => {
        expect(await render(true, { CPOE_est_att: 9 })).not.toContain('CPOE (est.)');
        expect(await render(true, { CPOE_est_att: 10 })).toContain('CPOE (est.)');
        expect(await render(true, { CPOE: 0.1 })).not.toContain('CPOE (est.)');
    });

    test('college lines never carry it', async () => {
        expect(await render(true, {}, ESTIMATES, 'cfb')).not.toContain('CPOE (est.)');
    });

    test('off, or without an estimate, the section is what it was', async () => {
        const before = await render(false, {}, {});
        expect(await render(false)).toBe(before);
        expect(await render(true, {}, {})).toBe(before);
    });
});
