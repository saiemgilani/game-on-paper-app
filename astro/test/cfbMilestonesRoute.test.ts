/** /milestones reads five tables: one loaded without the others is a failed read, and a season with none of them yet is not. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, expect, test, vi } from 'vitest';
import { PLUS_OPEN } from './helpers/plusLock';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import Milestones from '../src/components/teamtools/Milestones.astro';

const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-milestones.json.gz', import.meta.url))).toString())['2026'];
const feed = { empty: [] as string[] };
vi.mock('../src/resources/playerScores', async (orig) => ({
    ...(await orig<typeof import('../src/resources/playerScores')>()),
    retrieveListTeams: async () => (feed.empty.includes('teams') ? [] : data.teams.map(([team_id, pos_team]: [number, string]) => ({ team_id, pos_team }))),
}));
vi.mock('../src/resources/whatIf', async (orig) => ({
    ...(await orig<typeof import('../src/resources/whatIf')>()),
    retrieveSeasonSchedule: async () => (feed.empty.includes('games') ? [] : data.games),
    retrieveYardLines: async (_s: number, stat: string) => (feed.empty.includes('lines') ? [] : data.lines[stat]),
}));
const { prepareMilestones } = await import('../src/routes/whatIf');
const load = (locals: object = {}) => prepareMilestones({ params: {}, url: new URL('https://gameonpaper.com/milestones'), locals, cache: { set: () => {} }, response: { headers: new Headers(), status: 200 } } as any);
beforeEach(() => { feed.empty = []; });

test('all of them', async () => {
    expect((await load()).boards!.map((b) => b.passed.length)).not.toContain(0);
});
test.each(['teams', 'games'])('box scores without the %s', async (name) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    feed.empty = [name];
    expect((await load()).boards).toBeNull();
});
test('a season not played yet', async () => {
    feed.empty = ['teams', 'games', 'lines'];
    expect((await load()).boards).toHaveLength(3);
});

test('once Plus opened, a reader without it gets the first five on each list and no near misses', async () => {
    const whole = await load(), free = await load(PLUS_OPEN);
    expect(free.locked).toBe(true);
    for (const [i, b] of free.boards!.entries()) {
        const all = whole.boards![i] as any;
        for (const [k, list] of Object.entries(b).filter(([, v]) => Array.isArray(v)) as [string, any[]][]) {
            if (!Array.isArray(list) || k === 'lines') continue;
            expect(list.length, k).toBeLessThanOrEqual(5);
            expect(list, k).toEqual(all[k].slice(0, list.length));
        }
    }
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const draw = (props: object, locals: object) => container.renderToString(Milestones, { props: props as any, locals: { league: 'cfb', ...locals } as any, request: new Request('https://gameonpaper.com/milestones') });
    const [wholeHtml, freeHtml] = [await draw(whole, {}), await draw(free, PLUS_OPEN)];
    expect(wholeHtml).not.toContain('id="milestones-plus"');
    expect(freeHtml).toContain('id="milestones-plus"');
    expect(freeHtml.match(/<tr/g)!.length).toBeLessThan(wholeHtml.match(/<tr/g)!.length);
});
