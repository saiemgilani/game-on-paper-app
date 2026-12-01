import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';

// #140 ('scoreboard-full-names'): the football card names its teams by location
// from md up; phones (and the flag-off page) keep the abbreviation.

function competitor(id: string, abbr: string, location: string, score: string) {
    return { id, score, team: { id, abbreviation: abbr, location, conferenceId: '8' }, curatedRank: { current: 99 }, records: [] };
}

function finalEvent(id: string, competitors: unknown[]) {
    const status = { period: 4, clock: 0, type: { id: '3', name: 'STATUS_FINAL', completed: true, detail: 'Final', shortDetail: 'Final' } };
    return { id, date: '2026-11-22T23:30Z', status, competitions: [{ id, date: '2026-11-22T23:30Z', status, notes: [], competitors }] };
}

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function grid(locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: {
            season: 2026, week: 13, isScoreboard: true,
            // competitors are [home, away]; 61 is on MEME_LIST, so cleanLocation lowercases it
            games: [finalEvent('401', [competitor('245', 'TA&M', 'Texas A&M', '17'), competitor('142', 'MIZ', 'Missouri', '24')]),
                finalEvent('402', [competitor('61', 'UGA', 'Georgia', '30'), competitor('0', 'TBD', '', '0')])],
        },
        request: new Request('https://gameonpaper.com/'),
        locals: locals as any, // Locals' cfContext is a Workers runtime field the render never reads
    });
    return html.slice(html.indexOf('class="row mb-3'));
}

describe('scoreboard full names', () => {
    test('flag on: the location from md up, the abbreviation below, both with the winner/loser styling', async () => {
        const html = await grid({}) /* the public viewer */;
        expect(html).toContain('<span class="d-none d-md-inline team-row-name-long" title="Missouri"><strong>Missouri</strong></span><span class="d-md-none"><strong>MIZ</strong></span>');
        expect(html).toContain('<span class="d-none d-md-inline" title="Texas A&amp;M"><span style="opacity: 0.5;">Texas A&amp;M</span></span><span class="d-md-none"><span style="opacity: 0.5;">TA&M</span></span>');
        // routed through cleanLocation, so the meme team keeps its lowercase
        expect(html).toContain('<strong>georgia</strong>');
    });

    test('flag on: a competitor with no location keeps its abbreviation alone', async () => {
        const html = await grid({}) /* the public viewer */;
        expect(html).toContain('<span style="opacity: 0.5;">TBD</span>');
        expect([...html.matchAll(/class="d-none d-md-inline(?: team-row-name-long(?: team-row-name-x{1,2}long)?)?"/g)]).toHaveLength(3);
    });

    test('flag on: a location carrying markup renders as text', async () => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const html = await container.renderToString(SchedulePage, {
            props: { season: 2026, week: 13, isScoreboard: true, games: [finalEvent('403', [competitor('9', 'X', '<img src=x onerror=alert(1)>', '1'), competitor('8', 'Y', 'Y State', '2')])] },
            request: new Request('https://gameonpaper.com/'),
            locals: { preview: true } as any,
        });
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });

    test('flag off: abbreviations only, no responsive name spans', async () => {
        // 'scoreboard-full-names' is public ('on'): off is the admin override
        const html = await grid({ flagOverrides: { 'scoreboard-full-names': false } });
        expect(html).not.toContain('d-md-inline');
        expect(html).not.toContain('Missouri');
        expect(html).toContain('<strong>MIZ</strong>');
    });
});

// #533: on real ESPN scoreboards (fixtures/README.md: nfl/scoreboard-20261129.json,
// cfb/scoreboard-2026-w13.json). The full-name flag is CFB-only: an NFL location is
// shared by two teams (New York, Los Angeles), so the NFL card keeps its abbreviation.
// A CFB name wraps only at spaces; one word too wide for the card ends in an ellipsis
// (full name in the title) instead of breaking mid-word ("Washingto / n").
function espnEvents(path: string) {
    return JSON.parse(readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8')).content.sbData.events;
}

async function fixtureGrid(path: string, locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: 13, isScoreboard: true, games: espnEvents(path) },
        request: new Request('https://gameonpaper.com/'),
        locals: locals as any,
    });
    return html.slice(html.indexOf('class="row mb-3'));
}

describe('scoreboard full names: CFB only, no mid-word breaks (#533)', () => {
    test('NFL, flag on: every card keeps its abbreviation, so the two New York and two LA teams stay apart', async () => {
        const html = await fixtureGrid('nfl/scoreboard-20261129.json', { preview: true, league: 'nfl' });
        expect(html).not.toContain('d-md-inline');
        for (const name of ['New York', 'Los Angeles', 'Washington', 'Arizona']) expect(html).not.toContain(name);
        // winners bold, losers faded, as with the flag off
        for (const abbr of ['NYG', 'NYJ', 'LAR', 'WSH']) expect(html).toContain(`<strong>${abbr}</strong>`);
        for (const abbr of ['IND', 'MIA', 'GB', 'LAC', 'ARI']) expect(html).toContain(`<span style="opacity: 0.5;">${abbr}</span>`);
    });

    test('NFL, flag on: the same render as the flag off', async () => {
        const on = await fixtureGrid('nfl/scoreboard-20261129.json', { preview: true, league: 'nfl' });
        const off = await fixtureGrid('nfl/scoreboard-20261129.json', { league: 'nfl' });
        const rows = (h: string) => [...h.matchAll(/<span class="align-self-center h4 mb-0[^"]*">[\s\S]*?<\/div>/g)].map((m) => m[0]);
        expect(rows(on)).toHaveLength(10);
        expect(rows(on)).toEqual(rows(off));
    });

    test('CFB, flag on: the location from md up, with its full name in a title', async () => {
        for (const locals of [{ preview: true }, { preview: true, league: 'cfb' }]) {
            const html = await fixtureGrid('cfb/scoreboard-2026-w13.json', locals);
            expect(html).toContain('<span class="d-none d-md-inline team-row-name-long team-row-name-xxlong" title="Massachusetts"><strong>Massachusetts</strong></span><span class="d-md-none"><strong>MASS</strong></span>');
            expect(html).toContain('<span class="d-none d-md-inline team-row-name-long team-row-name-xlong" title="Washington"><strong>Washington</strong></span><span class="d-md-none"><strong>WASH</strong></span>');
            expect(html).toContain('<span class="d-none d-md-inline team-row-name-long team-row-name-xxlong" title="Florida International"><strong>Florida International</strong></span>');
            expect(html).toContain('<span class="d-none d-md-inline" title="Oregon"><span style="opacity: 0.5;">Oregon</span></span>');
            expect([...html.matchAll(/class="d-none d-md-inline(?: team-row-name-long(?: team-row-name-x{1,2}long)?)?"/g)]).toHaveLength(6);
        }
    });

    test('CFB, flag on: no class that breaks a word anywhere; the name truncates with an ellipsis instead', async () => {
        const html = await fixtureGrid('cfb/scoreboard-2026-w13.json', { preview: true });
        expect(html).not.toContain('text-break');
        expect([...html.matchAll(/<span class="align-self-center h4 mb-0 d-flex align-items-end team-row-shrink"><span class="team-row-name">/g)]).toHaveLength(6);
        // the longest word sets the step, on the md-up span: International (13) is the smallest; Oregon stays full size
        expect(html).toMatch(/<span class="team-row-name"><span class="d-none d-md-inline team-row-name-long team-row-name-xxlong" title="Florida International">/);
        expect(html).toMatch(/<span class="team-row-name"><span class="d-none d-md-inline" title="Oregon">/);
        expect([...html.matchAll(/class="d-flex me-auto team-row-shrink"/g)]).toHaveLength(6);
        expect([...html.matchAll(/class="d-flex flex-column me-3 align-self-center team-row-shrink"/g)]).toHaveLength(6);

        const css = readFileSync(new URL('../public/assets/css/index.css', import.meta.url), 'utf8');
        const rule = (sel: string) => css.match(new RegExp(`${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
        expect(rule('.team-row-name')).toMatch(/overflow:\s*hidden/);
        expect(rule('.team-row-name')).toMatch(/text-overflow:\s*ellipsis/);
        expect(rule('.team-row-name')).toMatch(/overflow-wrap:\s*normal/);
        expect(rule('.team-row-name')).toMatch(/word-break:\s*normal/);
        expect(rule('.team-row-shrink')).toMatch(/min-width:\s*0/);
        expect(rule('.team-row-name-long')).toMatch(/font-size:\s*0\.8em/);
        expect(css).toMatch(/\.team-row-name-long\.team-row-name-xlong\s*\{\s*font-size:\s*0\.68em/);
        expect(css).toMatch(/\.team-row-name-long\.team-row-name-xxlong\s*\{\s*font-size:\s*0\.6em/);
    });

    test('CFB, flag on: the possession dot sits outside the clipped name, so an ellipsis never hides it', async () => {
        const { default: TeamRow } = await import('../src/components/schedule/TeamRow.astro');
        const [, wash] = espnEvents('cfb/scoreboard-2026-w13.json').find((e: { id: string }) => e.id === '401858541').competitions[0].competitors;
        const espnStatus = { type: { name: 'STATUS_IN_PROGRESS', completed: false, detail: '8:32 - 3rd' } };
        const row = (fullName: boolean, isRedZone: boolean) => container.renderToString(TeamRow, {
            props: { espnComp: wash, espnStatus, hasBall: true, isRedZone, winner: false, completed: false, spacer: '', fullName },
            locals: {} as any,
        });
        expect(await row(true, false)).toContain('<span class="align-self-center h4 mb-0 d-flex align-items-end team-row-shrink"><span class="team-row-name"><span class="d-none d-md-inline team-row-name-long team-row-name-xlong" title="Washington"><span>Washington</span></span><span class="d-md-none"><span>WASH</span></span></span><span class="ms-1 text-primary">&#8226;</span></span>');
        expect(await row(true, true)).toContain('</span></span><span class="ms-1 text-danger">&#8226;</span></span>');
        // flag off: the row as it was before #140
        expect(await row(false, false)).toContain('<span class="align-self-center h4 mb-0"><span>WASH</span> <span class="ms-1 text-primary">&#8226;</span></span>');
    });
});

// Design review ('scoreboard-full-names'): at four cards a row a wrapped name ("Ole / Miss") made one card taller
// than its neighbours and the Stats/TV buttons no longer lined up. With full names each card fills its grid row
// (col d-flex flex-column, card flex-grow-1) and its body is a flex column whose button row sits at the bottom
// (mt-auto). Phones get the compact rows (d-md-none), which this does not touch.
describe('scoreboard full names: equal-height cards, buttons on one line', () => {
    const cards = (html: string) => [...html.matchAll(/<div class="col-xl-3[\s\S]*?game-thumb-actions[^"]*"/g)].map((m) => m[0]);

    test('CFB, flag on: every card fills its row and pins its button row to the bottom', async () => {
        const html = await fixtureGrid('cfb/scoreboard-2026-w13.json', { preview: true });
        const all = cards(html);
        expect(all).toHaveLength(3);
        for (const card of all) {
            expect(card).toMatch(/^<div class="col-xl-3 col-lg-6 d-flex flex-column"(?: data-team-ids="[\d,]+")?>/);
            expect(card).toMatch(/<div class="row border rounded m-2 mb-4 [^"]*\bflex-grow-1\b[^"]*"/);
            expect(card).toMatch(/<div class="col p-3 position-relative d-flex flex-column">/);
            expect(card).toMatch(/class="d-flex justify-content-between game-thumb-actions mt-auto"$/);
        }
    });

    test('CFB, flag off (and NFL, no full names): the card as it was', async () => {
        // flag off: the public CFB render with full names overridden off; NFL (no full names) with 'gop-plus' overridden off
        for (const [path, locals] of [['cfb/scoreboard-2026-w13.json', { flagOverrides: { 'scoreboard-full-names': false } }], ['nfl/scoreboard-20261129.json', { preview: true, league: 'nfl', flagOverrides: { 'gop-plus': false } }]] as const) {
            const all = cards(await fixtureGrid(path, locals));
            expect(all.length, path).toBeGreaterThan(0);
            for (const card of all) {
                expect(card).toMatch(/^<div class="col-xl-3 col-lg-6">/);
                expect(card).not.toMatch(/flex-grow-1|mt-auto/);
                expect(card).toMatch(/<div class="col p-3(?: position-relative)?">/);
            }
        }
    });

    test("'gop-plus' off: the public scoreboard has no My teams bar and no team-id attributes anywhere", async () => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const html = await container.renderToString(SchedulePage, {
            props: { season: 2026, week: 13, isScoreboard: true, games: espnEvents('cfb/scoreboard-2026-w13.json') },
            request: new Request('https://gameonpaper.com/'),
            locals: {} as any,
        });
        expect(html).toContain('class="row mb-3');  // the grid did render
        expect(html).not.toContain('id="my-teams"');
        expect(html).not.toContain('my-teams-sheet');
        expect(html).not.toContain('data-team-ids');
    });

    test('phones: the compact rows carry none of the equal-height classes', async () => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const html = await container.renderToString(SchedulePage, {
            props: { season: 2026, week: 13, isScoreboard: true, games: espnEvents('cfb/scoreboard-2026-w13.json') },
            request: new Request('https://gameonpaper.com/'),
            locals: { preview: true } as any,
        });
        const rows = html.slice(html.indexOf('game-compact-list'), html.indexOf('class="row mb-3'));
        expect([...rows.matchAll(/class="game-banner /g)]).toHaveLength(3);
        expect(rows).not.toMatch(/flex-grow-1|mt-auto/);
    });
});
