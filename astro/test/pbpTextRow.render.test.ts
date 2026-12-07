// 'pbp-text-row': on a phone each play's text takes its own line below the numbers. Flag off, the football PlaysTable
// (a CFB and an NFL game) and basketball's period tables (both the plain table and the 'bball-pbp-controls' one, all four
// leagues) render byte for byte main's: the files under __pbp_text_row_byte_identity__ were captured ON MAIN (7df72684a),
// a detached worktree with only this harness copied in, and are never regenerated from a branch. Flag on, the markup is
// the flag-off markup plus the roles, the hooks and one inline stylesheet, and nothing else.
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test } from 'vitest';
import PlaysTable from '../src/components/game/plays/PlaysTable.astro';
import NbaPlaysTable from '../src/components/nba/game/NbaPlaysTable.astro';
import { fromProcessor, type NbaGame } from '../src/resources/nbaGame';
import type { BasketballLeague } from '../src/utils/league';
import { FLAGS } from '../src/utils/features';

const FOOTBALL: ['cfb' | 'nfl', string][] = [['cfb', 'game-401729745.json.gz'], ['nfl', 'game-401772944-nfl.json.gz']];
const BASKETBALL: [BasketballLeague, string][] = [['nba', '401766458'], ['wnba', '401736287'], ['mbb', '401744223'], ['wbb', '401805076']];
const footballPlays = (file: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))).toString()).plays.filter((_: unknown, i: number) => i % 7 === 0);
// every sixth play, so every period is there and the snapshots stay small
const bball = (lg: BasketballLeague, id: string): NbaGame => {
    const g = fromProcessor(JSON.parse(readFileSync(new URL(`./fixtures/${lg}/game_${id}_processor.json`, import.meta.url)).toString()), lg);
    return { ...g, plays: g.plays.filter((_, i) => i % 6 === 0) };
};
const snap = (name: string) => `./__pbp_text_row_byte_identity__/${name}.html`;
// the controls' module script is linked by its absolute path, which differs per checkout
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });
const football = async (league: string, file: string, on: boolean) => normalize(await container.renderToString(PlaysTable, {
    props: { plays: footballPlays(file), prefix: 'all', expandable: true, showGuide: true },
    locals: { league, preview: true, flagOverrides: { 'pbp-text-row': on } } as App.Locals,
}));
const basketball = async (lg: BasketballLeague, id: string, controls: boolean, on: boolean) => normalize(await container.renderToString(NbaPlaysTable, {
    props: { game: bball(lg, id) }, request: new Request(`https://gameonpaper.com/${lg}/game/${id}`),
    locals: { league: lg, preview: true, flagOverrides: { 'bball-pbp-controls': controls, 'pbp-text-row': on } } as App.Locals,
}));

/** the flag-on markup less exactly what the flag adds: what is left must be the flag-off markup */
const strip = (h: string) => h
    .replace(/<style>\s*@media \(max-width: 767\.98px\)[\s\S]*?<\/style>/g, '')
    .replace(/ role="(?:table|rowgroup|row|cell|columnheader)"/g, '')
    .replace(/ data-flag="pbp-text-row"/g, '')
    .replace(/ class="pbp-text"/g, '')
    .replace(/ pbp-tr"/g, '"')
    .replace(/;--pbp-cols:4"/g, ';"')
    .replace(/ style="--pbp-cols:\d"/g, '');

describe("'pbp-text-row'", () => {
    test('is a preview flag', () => { expect(FLAGS['pbp-text-row']).toBe('preview'); });

    // strip() drops the stylesheet whole, so pin the rules the layout leans on: the accordion's detail row hidden unless
    // open or opening, the text on its own full-width second line, and the clock column plus --pbp-cols equal ones
    test('the stylesheet keeps the rules the layout needs', async () => {
        const css = (await football('cfb', FOOTBALL[0][1], true)).match(/<style>[\s\S]*?<\/style>/)![0];
        expect(css).toContain('tr.accordion-body:not(.show):not(.collapsing) { display: none; }');
        expect(css).toContain('.pbp-text { grid-column: 1 / -1; grid-row: 2; }');
        expect(css).toContain('grid-template-columns: minmax(0, 1.4fr) repeat(var(--pbp-cols), minmax(0, 1fr));');
    });

    test.each(FOOTBALL)('%s PlaysTable: off is main byte for byte; on adds only roles, hooks and the style', async (league, file) => {
        const off = await football(league, file, false);
        await expect(off).toMatchFileSnapshot(snap(`${league}-plays-table`));
        expect(off).not.toMatch(/pbp-t|role="(?:table|rowgroup|row|cell|columnheader)"/);
        const on = await football(league, file, true);
        expect(strip(on)).toBe(off);
        // one stylesheet, before the table it styles, so the grid is known before a row paints
        expect(on.match(/<style>/g)).toHaveLength(1);
        expect(on.indexOf('<style>')).toBeLessThan(on.indexOf('<table'));
        // every play row (every seventh play of the game, so every quarter): still one <tr> (the accordion toggles from either line), its six cells, one of them the text;
        // the detail row keeps its id and the summary row's href points at it
        const rows = [...on.matchAll(/<tr role="row" data-period="(\d+)" data-play-row="1" data-bs-toggle="collapse" href="#(play-all-\d+)"[^>]*>([\s\S]*?)<\/tr>/g)];
        expect(rows.length).toBe(footballPlays(file).length);
        for (const [, , id, cells] of rows) {
            expect(cells.match(/<td role="cell"/g)).toHaveLength(6);
            expect(cells.match(/class="pbp-text"/g)).toHaveLength(1);
            expect(on).toContain(`id="${id}"`);
        }
        expect(on.match(/<th role="columnheader"/g)).toHaveLength(6);
    });

    test.each(BASKETBALL)('%s period tables: off is main byte for byte, plain and with controls; on adds only roles, hooks and the style', async (lg, id) => {
        for (const controls of [false, true]) {
            const off = await basketball(lg, id, controls, false);
            await expect(off).toMatchFileSnapshot(snap(`${lg}-${controls ? 'controls' : 'plain'}`));
            expect(off).not.toMatch(/pbp-t|role="(?:table|rowgroup|row|cell|columnheader)"/);
            const on = await basketball(lg, id, controls, true);
            expect(strip(on)).toBe(off);
            expect(on.match(/<style>/g)).toHaveLength(1);
            const tables = on.match(/<table [^>]*>/g)!;
            expect(tables.length).toBeGreaterThan(1);
            for (const t of tables) expect(t).toMatch(new RegExp(`pbp-tr.*role="table".*--pbp-cols:${controls ? 4 : 2}.*data-flag="pbp-text-row"`));
            // every play is one row with one text cell; the controls' filter hooks stay on the row
            const rows = on.match(/<tr role="row"[^>]*>(?:(?!<\/tr>)[\s\S])*<\/tr>/g)!.filter((r) => !r.includes('<th'));
            expect(rows.length).toBe(bball(lg, id).plays.length);
            for (const r of rows) {
                expect(r.match(/<td role="cell"/g)).toHaveLength(controls ? 6 : 4);
                expect(r.match(/class="pbp-text"/g)).toHaveLength(1);
                if (controls) expect(r).toMatch(/ data-k(?:="[^"]*")? data-team/);
            }
        }
    });
});
