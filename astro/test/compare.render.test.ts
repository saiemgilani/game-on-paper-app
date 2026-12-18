import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { categoryColumns, formatPlayerMetric, percentileOf } from '../src/utils/players';
import { generateColorRampValue } from '../src/utils/misc';

// The compare page rendered over the player pages' captured Data API bodies (see
// fixtures/README.md). A second CFB passer is McCord's rows under another id and name,
// so two cards render from real producer rows.
const cfb = JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url)).toString());
const nfl = JSON.parse(readFileSync(new URL('./fixtures/player-nfl-16800-2024.json', import.meta.url)).toString());
const other = { ...cfb.identity, espn_id: '5000001', player_id: '5000001', name: 'Second Passer', seasons: [2024] };
const otherRows = cfb.seasons.data.filter((r: any) => r.season === 2024 && r.category === 'passing')
    // EPA/DB has no percentile at all; Pass SR% is 95th among QBs but 5th overall, so the
    // shade says which one the cell read. Every other column carries a position percentile
    // (the captured rows predate `_pos_pct`), so this card never falls back to all players.
    .map((r: any) => ({
        ...r,
        ...Object.fromEntries(Object.keys(r).filter((k) => k.endsWith('_pct') && !k.endsWith('_pos_pct')).map((k) => [k.replace(/_pct$/, '_pos_pct'), r[k]])),
        player_id: '5000001', EPAplay_pct: null, EPAplay_pos_pct: null, success_pos_pct: 95, success_pct: 5,
        success_rank: 16, EPAplay_rank: null,
    }));

// every nullable identity field null but the team name, and no season rows
const bare = { ...cfb.identity, espn_id: '5000002', player_id: '5000002', name: 'Bare Player', position: null, jersey: null, team_id: null, team: 'Syracuse', headshot_url: null, seasons: [] };

// No read reaches the network: anything the resource mocks below leave to the real module
// (meta, games, splits, percentiles, boards) answers an empty body, and is recorded.
const net = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => (net.calls.push(String(url)), new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } })),
}));
const feed = { throws: new Set<string>() };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayer: async (id: string, league = 'cfb') => {
        if (feed.throws.has(id)) throw new Error('Data API 503');
        if (league === 'nfl') return id === '16800' ? nfl.identity : null;
        return id === '4433971' ? cfb.identity : id === '5000001' ? other : id === '5000002' ? bare : null;
    },
    retrievePlayerSeasons: async (id: string, league = 'cfb') =>
        (league === 'nfl' ? nfl.seasons.data : id === '5000001' ? otherRows : id === '5000002' ? [] : cfb.seasons.data),
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function render(league: 'cfb' | 'nfl', query: string, locals: Record<string, unknown> = { preview: true }) {
    const { default: Page } = await import(league === 'nfl' ? '../src/pages/nfl/players/compare.astro' : '../src/pages/players/compare.astro');
    const path = league === 'nfl' ? '/nfl/players/compare' : '/players/compare';
    return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com${path}${query}`), locals: renderLocals(locals) });
}
const html = async (league: 'cfb' | 'nfl', query: string) => (await render(league, query)).text();
/** The route step alone, for the branches that rewrite to /404 (the container has no /404 page). */
async function prep(path: string, locals: Record<string, unknown> = { preview: true }) {
    const { prepareCompare } = await import('../src/routes/compare');
    const astro: any = { locals, url: new URL(`https://gameonpaper.com${path}`), response: { headers: new Headers() }, cache: { set: () => {} } };
    return prepareCompare(astro, 'cfb');
}
/** One player's column header (his card) in the compare table. */
const card = (page: string, id: string) => page.split(`data-compare-card="${id}"`)[1]?.split('</th>')[0] ?? '';
/** One player's metric cells for a category, in row order, each [class, text]. */
const metricCells = (page: string, id: string, cat: string) => [...(page.split(`data-compare-category="${cat}"`)[1] ?? '').split('</tbody>')[0]
    .matchAll(new RegExp(`<td class="([^"]*numeral[^"]*)"[^>]*data-compare-player="${id}"[^>]*>([\\s\\S]*?)<\\/td>`, 'g'))].map((m) => [m[1], m[2].replace(/<[^>]*>/g, '').trim()]);
/** A category's tbody. */
const section = (page: string, cat: string) => (page.split(`data-compare-category="${cat}"`)[1] ?? '').split('</tbody>')[0];

describe('the player-compare flag', () => {
    test('flag off (override), the page is the site\'s 404 and the player page has no Compare button', async () => {
        const off = { flagOverrides: { 'player-compare': false } };
        expect(await prep('/players/compare?ids=4433971,5000001', off)).toEqual({ notFound: true });
        const { default: Player } = await import('../src/pages/players/[id].astro');
        const page = await container.renderToString(Player, { params: { id: '4433971' }, request: new Request('https://gameonpaper.com/players/4433971?season=2024'), locals: renderLocals(off) });
        expect(page).toContain('Kyle McCord');
        expect(page).not.toContain('player-compare-link');
        expect(page).not.toContain('nav-player-compare');
    });
    test('on (public viewer), the player page links to a comparison seeded with him', async () => {
        const { default: Player } = await import('../src/pages/players/[id].astro');
        const page = await container.renderToString(Player, { params: { id: '4433971' }, request: new Request('https://gameonpaper.com/players/4433971?season=2024'), locals: renderLocals({}) });
        expect(page).toMatch(/id="player-compare-link"\s+href="\/players\/compare\?ids=4433971&amp;season=2024"/);
        // one button (the #359 merge had left a second copy after the Pro link: two "Compare"s, one id twice)
        expect(page.match(/id="player-compare-link"/g)).toHaveLength(1);
        expect(page.match(/>Compare<\/a>/g)).toHaveLength(1);
        // and the header's Tools menu lists the page
        expect(page).toMatch(/href="\/players\/compare" class="dropdown-item" id="nav-player-compare"/);
    });
});

describe('CFB compare page', () => {
    test('two passers side by side, one card each, same rows in the same order', async () => {
        const page = await html('cfb', '?ids=4433971,5000001&season=2024');
        expect(page.match(/data-compare-card="/g)).toHaveLength(2);
        const a = card(page, '4433971');
        const b = card(page, '5000001');
        expect(a).toContain('Kyle McCord');
        expect(a).toContain('img-circle-bg');
        expect(a).toContain('team-logo-183');
        expect(b).toContain('Second Passer');
        // McCord ran too, so both cards list rushing; the second has dashes there
        expect(metricCells(page, '4433971', 'rushing').length).toBe(categoryColumns('rushing').length);
        expect(metricCells(page, '5000001', 'rushing').every(([, t]) => t === '—')).toBe(true);
        // each metric cell is the season table's: the leaderboard format, shaded by his position percentile
        // (a preview render, so 'football-count-grouping' groups the counts: the format's `group`)
        const line = cfb.seasons.data.find((r: any) => r.season === 2024 && r.category === 'passing');
        const cells = metricCells(page, '4433971', 'passing');
        categoryColumns('passing').forEach(([k], i) => {
            const shade = generateColorRampValue(percentileOf(line, k, true), 100);
            expect(cells[i][1].startsWith(formatPlayerMetric('passing', k, line[k], undefined, true)), k).toBe(true);
            if (shade) expect(cells[i][0], k).toContain(shade);
        });
        // a null percentile is an unshaded cell
        const epa = categoryColumns('passing').findIndex(([k]) => k === 'EPAplay');
        expect(metricCells(page, '5000001', 'passing')[epa][0]).not.toMatch(/hulk-bg-level/);
        // the shade is his position percentile, not the overall one
        const sr = categoryColumns('passing').findIndex(([k]) => k === 'success');
        expect(metricCells(page, '5000001', 'passing')[sr][0]).toContain(generateColorRampValue(95, 100)!);
        expect(metricCells(page, '5000001', 'passing')[sr][0]).not.toContain(generateColorRampValue(5, 100)!);
        // a phone gets the team abbreviation, md and up the name
        expect(a).toMatch(/<span class="d-md-none"[^>]*>QB \/ #6 \/ SYR<\/span>/);
        expect(a).toMatch(/<span class="d-none d-md-inline"[^>]*>QB \/ #6 \/ Syracuse<\/span>/);
    });
    test('one table: a player per column, each metric one row with its label once and a cell per player', async () => {
        const page = await html('cfb', '?ids=4433971,5000001&season=2024');
        expect(page.match(/id="player-compare-cards"/g)).toHaveLength(1);
        expect(page.match(/<table/g)).toHaveLength(1);
        // a value, its #rank and its mark never wrap apart in a narrow phone column (CodeRabbit on #546)
        for (const id of ['4433971', '5000001']) expect(metricCells(page, id, 'passing').every(([c]) => c.includes('text-nowrap')), id).toBe(true);
        for (const cat of ['passing', 'rushing']) {
            const rows = section(page, cat).split('<tr').slice(1).filter((r) => r.includes('scope="row"'));
            expect(rows.length, cat).toBe(categoryColumns(cat).length);
            rows.forEach((r, i) => {
                expect(r, `${cat} ${i}`).toContain(`>${categoryColumns(cat)[i][1]}</th>`);
                expect(r.match(/data-compare-player="/g), `${cat} ${i}`).toHaveLength(2);
            });
        }
    });
    test('the best leaderboard rank in a row is bold and marked; a tie marks both; one ranked player marks nobody', async () => {
        const page = await html('cfb', '?ids=4433971,5000001&season=2024');
        const sr = categoryColumns('passing').findIndex(([k]) => k === 'success');
        const a = metricCells(page, '4433971', 'passing');
        const b = metricCells(page, '5000001', 'passing');
        // Pass SR%: #6 beats #16
        expect(a[sr][0]).toContain('fw-bold');
        expect(a[sr][1]).toContain('▲');
        expect(b[sr][0]).not.toContain('fw-bold');
        expect(b[sr][1]).not.toContain('▲');
        // Sack-Adj Yds: both #1, a tie, both marked
        const yd = categoryColumns('passing').findIndex(([k]) => k === 'sack_adj_yards');
        expect(a[yd][0]).toContain('fw-bold');
        expect(b[yd][0]).toContain('fw-bold');
        // EPA/DB: only McCord is ranked (the second passer has no rank), so nobody is marked
        const epa = categoryColumns('passing').findIndex(([k]) => k === 'EPAplay');
        expect(a[epa][0]).not.toContain('fw-bold');
        expect(a[epa][1]).not.toContain('▲');
        // rushing: only McCord has a line, so no row there is marked
        expect(section(page, 'rushing')).not.toContain('data-compare-best');
        // the caption says what the mark means
        expect(page.split('id="player-compare-provenance"')[1].split('</p>')[0]).toContain('the best of those ranks in a row is bold and marked');
    });
    test('a season the player has no line in says so, with the seasons he has', async () => {
        const page = await html('cfb', '?ids=4433971,5000001&season=2023');
        expect(card(page, '5000001')).toMatch(/data-compare-no-season[^>]*>No 2023 season \(played 2024\)</);
        // McCord played 2023: his header is the season, no note
        expect(card(page, '4433971')).not.toContain('data-compare-no-season');
        expect(card(page, '4433971')).toContain('>2023<');
    });
    test('the caption says what the number and the shading each mean; a card shaded among all players says so', async () => {
        const page = await html('cfb', '?ids=4433971,5000001&season=2024');
        const caption = page.split('id="player-compare-provenance"')[1].split('</p>')[0];
        // the faded number is the national leaderboard rank, not a position rank
        expect(caption).toContain('rank on that season\'s leaderboard, among all qualified players at every position');
        expect(caption).toContain('Shading is his percentile among his position group, or among all qualified players where a card says so');
        // McCord's captured rows carry no _pos_pct, so his cells are shaded by _pct: his card says so
        const a = card(page, '4433971');
        expect(a).toContain('data-compare-shading-all');
        expect(a).toContain('Shaded among all qualified players');
        // and a cell's hover names the pool it read
        expect(section(page, 'passing')).toMatch(/data-compare-player="4433971"[^>]*title="[^"]*percentile among all qualified players"/);
        // every shaded cell of the second card read a position percentile: no note
        expect(card(page, '5000001')).not.toContain('data-compare-shading-all');
    });
    test('no position, jersey or team id: no stray separators, and a phone falls back to the team name', async () => {
        const c = card(await html('cfb', '?ids=5000002'), '5000002');
        expect(c).toMatch(/<span class="d-md-none"[^>]*>Syracuse<\/span>/);
        expect(c).toMatch(/<span class="d-none d-md-inline"[^>]*>Syracuse<\/span>/);
        // the old markup put the separator outside the spans, before them
        expect(c).not.toMatch(/>\s*\/\s*<span class="d-md-none"/);
    });
    test('a season the player never played links his name to his career page', async () => {
        const page = await html('cfb', '?ids=4433971,5000001&season=2023');
        expect(card(page, '4433971')).toContain('href="/players/4433971?season=2023"');
        expect(card(page, '5000001')).toContain('href="/players/5000001"');
    });
    test('an id the API has no player for is dropped, and the page is not cached', async () => {
        const res = await render('cfb', '?ids=4433971,9999');
        expect((await res.text()).match(/data-compare-card="/g)).toHaveLength(1);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
    });
    test('remove links drop one id; the add box carries the rest and the season', async () => {
        const page = await html('cfb', '?ids=4433971,5000001&season=2024');
        expect(card(page, '4433971')).toContain('href="/players/compare?ids=5000001&amp;season=2024"');
        expect(page).toContain('data-template="/players/compare?ids=4433971,5000001,__ID__&amp;season=2024"');
        expect(page).toContain('id="player-compare-season"');
    });
    test('bad ids are dropped, an unknown player is left out, at most four cards', async () => {
        const page = await html('cfb', '?ids=4433971,abc,9999,4433971');
        expect(page.match(/data-compare-card="/g)).toHaveLength(1);
        expect(page).not.toContain('data-compare-card="9999"');
    });
    test('repeated ?ids= params are one list', async () => {
        const page = await html('cfb', '?ids=4433971&ids=5000001&season=2024');
        expect(page.match(/data-compare-card="/g)).toHaveLength(2);
    });
    test('no ids is the empty page with the add box', async () => {
        const page = await html('cfb', '');
        expect(page).toContain('id="player-compare-empty"');
        expect(page).toContain('id="player-compare-add"');
    });
    test('a failed read is one unavailable card, and the page is not cached', async () => {
        feed.throws.add('5000001');
        try {
            const res = await render('cfb', '?ids=4433971,5000001');
            const page = await res.text();
            expect(card(page, '5000001')).toContain('unavailable right now');
            expect(card(page, '4433971')).toContain('Kyle McCord');
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        } finally {
            feed.throws.clear();
        }
    });
    test('a malformed season is a 404', async () => {
        expect(await prep('/players/compare?ids=4433971&season=24')).toEqual({ notFound: true });
        // zero-padded: would parse to 0 or 202 and every link would drop or mangle it
        expect(await prep('/players/compare?ids=4433971&season=0000')).toEqual({ notFound: true });
        expect(await prep('/players/compare?ids=4433971&season=0202')).toEqual({ notFound: true });
    });
});

describe('NFL compare page', () => {
    test('a traded receiver\'s card is his busiest team that season', async () => {
        const page = await html('nfl', '?ids=16800&season=2024');
        const a = card(page, '16800');
        expect(a).toContain('Davante Adams');
        expect(a).toContain('team-logo-20');
        expect(a).toContain('href="/nfl/players/16800?season=2024"');
        expect(metricCells(page, '16800', 'receiving').length).toBe(categoryColumns('receiving').length);
    });
});
