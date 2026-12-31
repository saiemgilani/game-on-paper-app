/** Stadiums (/stadiums): the crowds against a second calculation in Python (test/fixtures/README.md), and the map against known places. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { describe, expect, test } from 'vitest';
import { checkFreePart } from './helpers/plusLock';
import Stadiums from '../src/components/teamtools/Stadiums.astro';
import outline from '../src/static/us-states.json';
import { onMap, sortStadiums, stadiums, type HomeGameRow, type StadiumRow } from '../src/utils/stadiums';

const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-stadiums.json.gz', import.meta.url))).toString()) as {
    rows: StadiumRow[]; games: HomeGameRow[]; python: Record<string, { crowd: number | null; same: boolean }>;
};
const list = stadiums(data.rows, data.games);
const team = (name: string) => list.find((s) => s.name === name)!;

describe('stadiums', () => {
    test('every FBS team has one, with the average crowd Python gets', () => {
        expect(list).toHaveLength(138);
        for (const s of list) expect(s.crowd ?? -1, s.name).toBeCloseTo(data.python[s.id].crowd ?? -1, 6);
    });
    test('a team that moved is named with its new field and none of the old one\'s numbers', () => {
        const moved = list.filter((s) => !data.python[s.id].same);
        expect(moved.map((s) => [s.name, s.stadium, s.capacity, s.opened, s.feet, s.full])).toEqual([['Northwestern', 'Ryan Field', null, null, null, null]]);
    });
    test('elevation is in feet and names drop our table\'s brackets', () => {
        expect(Math.round(team('Wyoming').feet!)).toBe(7218);
        expect(team('LSU').stadium).toBe('Tiger Stadium');
        expect(list.some((s) => s.stadium.includes('('))).toBe(false);
    });
    test('orders best first, and a missing number last', () => {
        expect(sortStadiums(list, 'capacity')[0].name).toBe('Michigan');
        expect(sortStadiums(list, 'opened')[0].name).toBe('Georgia Tech');
        expect(sortStadiums(list, 'capacity').at(-1)!.name).toBe('Northwestern');
    });
    test('a repeated, unfinished or neutral game does not count', () => {
        const row = data.rows[0], g = { game_id: 1, completed: true, neutral_site: false, home_id: row.team_id, venue_id: row.venue_id, venue: 'x', attendance: 100 };
        const crowd = stadiums([row], [g, g, { ...g, game_id: 2, attendance: 300 }, { ...g, game_id: 3, neutral_site: true, attendance: 9 }, { ...g, game_id: 4, completed: false, attendance: 9 }, { ...g, game_id: 5, attendance: 0 }])[0].crowd;
        expect(crowd).toBe(200);
    });
    test('the projection puts the four corners where the state borders meet, and everything on the canvas', () => {
        const corner = onMap(36.99908, -109.04523);
        const points = [...outline.path.matchAll(/([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
        expect(Math.min(...points.map(([x, y]) => Math.hypot(x - corner.x, y - corner.y)))).toBeLessThan(1);
        for (const s of list) expect(s.x > 0 && s.x < outline.width && s.y > 0 && s.y < outline.height, s.name).toBe(true);
    });
});

describe('the page', () => {
    test('once Plus opened, a reader without it: the whole map, ten rows of the table and nothing to pick', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const at = async (locked: boolean) => container.renderToString(Stadiums as any, { props: { season: 2026, sort: 'capacity', conference: null, conferences: [], list: sortStadiums(list, 'capacity'), locked } as any, request: new Request('https://gameonpaper.com/stadiums'), locals: { league: 'cfb' } as any });
        const free = await at(true), doc = new JSDOM(free).window.document;
        checkFreePart(free, await at(false), 'stadiums-plus');
        expect(doc.querySelectorAll('#stadiums-map circle')).toHaveLength(list.length);
        expect(doc.querySelectorAll('#stadiums-table tbody tr')).toHaveLength(10);
        expect(doc.querySelector('#stadiums-controls')).toBeNull();
    }, 60_000);
    test('reads map, menus, table: a conference loads at the map it changes, an order at the table it changes', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const conferences = [...new Set(list.map((s) => s.conference))].sort();
        const props = { season: 2026, sort: 'crowd', conference: 'SEC', conferences, list: list.filter((s) => s.conference === 'SEC') };
        const html = await container.renderToString(Stadiums as any, { props: props as any, request: new Request('https://gameonpaper.com/stadiums?conference=SEC&sort=crowd'), locals: { league: 'cfb' } as any });
        const doc = new JSDOM(html).window.document;
        const order = [...doc.querySelectorAll('h1, #stadiums-lead, #stadiums-map, #stadiums-conference, #stadiums-sort, #stadiums-table, #stadiums-note')].map((e) => e.id || e.localName);
        expect(order).toEqual(['h1', 'stadiums-lead', 'stadiums-map', 'stadiums-conference', 'stadiums-sort', 'stadiums-table', 'stadiums-note']);
        expect(doc.querySelector('h1')!.textContent).toBe('SEC Stadiums');
        expect(doc.querySelectorAll('#stadiums-map circle')).toHaveLength(props.list.length);
        expect(doc.querySelectorAll('#stadiums-table tbody tr')).toHaveLength(props.list.length);
        const urls = (id: string) => [...doc.querySelectorAll<HTMLOptionElement>(`#${id} option`)].map((o) => o.value);
        expect(urls('stadiums-conference').filter((u) => u.includes('#'))).toEqual([]);
        expect(urls('stadiums-sort').every((u) => u.endsWith('#stadiums-controls') && u.includes('conference=SEC'))).toBe(true);
        expect(doc.querySelector('#stadiums-controls #stadiums-sort')).not.toBeNull();
    }, 60_000);
});
