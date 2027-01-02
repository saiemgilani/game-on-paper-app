import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { beforeAll, expect, test } from 'vitest';
import { renderLocals } from './helpers/renderLocals';
import { averages, reconcile, sampleSeason, type Game } from '../src/utils/marginWall';
import Page from '../src/pages/nba/margin-wall.astro';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const page = (query: string, preview = true, flagOverrides = {}) => container.renderToResponse(Page, {
    request: new Request('https://example.invalid/nba/margin-wall' + query),
    locals: renderLocals({ preview, flagOverrides }),
});

test('visitors, disabled views and invalid teams cannot view the wall', async () => {
    await expect(page('', false)).rejects.toThrow('/404');
    await expect(page('', true, { 'bball-margin-wall': false })).rejects.toThrow('/404');
    await expect(page('', true, { nba: false })).rejects.toThrow('/404');
    await expect(page('?team=unknown')).rejects.toThrow('/404');
});

test('thirty linked miniatures and a keyboard-expandable team view are private', async () => {
    const league = await page('');
    expect(league.headers.get('cache-control')).toContain('no-store');
    expect(league.headers.get('x-robots-tag')).toContain('noindex');
    const html = await league.text();
    expect(html.match(/href="\?team=/g)).toHaveLength(30);
    expect(html).toContain('Synthetic preview');
    const team = await (await page('?team=Amber')).text();
    expect(team).toContain('Average margin');
    expect(team.match(/<summary[ >]/g)).toHaveLength(9);
    expect(team).toContain('Led ');
});

test('a buzzer change counts for the final but does not create phantom lead time', () => {
    const game: Game = { id: 'a',team: 'b',opponent: 'c',points: 2,allowed: 0,leadShare: 0,overtimes: 0 };
    const minutes = Array.from({ length: 48 }, (_, i) => ({
        game_id: 'a',team_id: 'b',minute: i + 1,margin: i === 47 ? 2 : 0,led_ms: 0,
    }));
    expect(reconcile(game, minutes).values.at(-1)).toBe(2);
    expect(() => reconcile({ ...game, leadShare: 1/48 }, minutes)).toThrow('mismatch');
    expect(() => reconcile({ ...game, points: 3 }, minutes)).toThrow('mismatch');
    expect(() => reconcile(game, minutes.slice(1))).toThrow('length');
    for (const change of [{ led_ms: 61000 }, { minute: 2 }, { team_id: 'c' }, { game_id: 'other' }]) {
        expect(() => reconcile(game, [{ ...minutes[0], ...change }, ...minutes.slice(1)])).toThrow('minute');
    }
});

test('each schedule is mirrored and overtime averages skip teams that did not play it', () => {
    const season = sampleSeason();
    expect(season.size).toBe(30);
    expect([...season.values()].flat().some(row => row.overtimes)).toBe(true);
    for (const [team, rows] of season) {
        expect(rows).toHaveLength(8);
        const means = averages(rows);
        expect(means[47].count).toBe(8);
        const overtime = rows.filter(row => row.overtimes);
        if (overtime.length) {
            expect(means[52].count).toBe(overtime.length);
            expect(means[52].value).toBe(overtime.reduce((sum, g) => sum + g.points - g.allowed, 0) / overtime.length);
        }
        for (const row of rows) {
            const reverse = season.get(row.opponent)!.find(r => r.id === row.id)!;
            expect(reverse.opponent).toBe(team);
            expect(reverse.points).toBe(row.allowed);
            expect(row.values.every((n, i) => n === -reverse.values[i])).toBe(true);
            expect(row.leadShare + reverse.leadShare).toBeLessThanOrEqual(1);
        }
    }
});
