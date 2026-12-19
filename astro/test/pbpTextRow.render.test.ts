// The stacked phone row (PbpTextRowStyle): on a phone each play's numbers take a compact first line and its text a
// full-width second one. The football PlaysTable (a CFB and an NFL game) and basketball's 'bball-pbp-controls' table
// (all four leagues) render main's markup plus exactly the explicit table roles, the `pbp-tr` / `pbp-text` hooks,
// `--pbp-cols` and one inline stylesheet: strip() removes those and what is left is pinned in __pbp_text_row_main__,
// captured ON MAIN (7df72684a, a detached worktree), so the layout measured against main is main's layout. Basketball's
// plain table (controls off) is main's markup untouched: stacked it was longer at every phone width. A later change to
// these tables updates the pins with `vitest -u`; the additions stay checked below.
import { renderLocals } from './helpers/renderLocals';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test } from 'vitest';
import PlaysTable from '../src/components/game/plays/PlaysTable.astro';
import NbaPlaysTable from '../src/components/nba/game/NbaPlaysTable.astro';
import { fromProcessor, type NbaGame } from '../src/resources/nbaGame';
import type { BasketballLeague } from '../src/utils/league';

const FOOTBALL: ['cfb' | 'nfl', string][] = [['cfb', 'game-401729745.json.gz'], ['nfl', 'game-401772944-nfl.json.gz']];
const BASKETBALL: [BasketballLeague, string][] = [['nba', '401766458'], ['wnba', '401736287'], ['mbb', '401744223'], ['wbb', '401805076']];
const footballPlays = (file: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))).toString()).plays.filter((_: unknown, i: number) => i % 7 === 0);
// every sixth play, so every period is there and the snapshots stay small
const bball = (lg: BasketballLeague, id: string): NbaGame => {
    const g = fromProcessor(JSON.parse(readFileSync(new URL(`./fixtures/${lg}/game_${id}_processor.json`, import.meta.url)).toString()), lg);
    return { ...g, plays: g.plays.filter((_, i) => i % 6 === 0) };
};
const snap = (name: string) => `./__pbp_text_row_main__/${name}.html`;
// the controls' module script is linked by its absolute path, which differs per checkout
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });
const football = async (league: string, file: string, props: { expandable?: boolean; caption?: string } = {}) => normalize(await container.renderToString(PlaysTable, {
    props: { plays: footballPlays(file), prefix: 'all', expandable: true, showGuide: true, ...props },
    locals: { league } as App.Locals,
}));
const basketball = async (lg: BasketballLeague, id: string, controls: boolean) => normalize(await container.renderToString(NbaPlaysTable, {
    props: { game: bball(lg, id) }, request: new Request(`https://gameonpaper.com/${lg}/game/${id}`),
    locals: renderLocals({ league: lg, preview: true, flagOverrides: { 'bball-pbp-controls': controls } }),
}));

/** the markup less exactly what the stacked row adds: what is left must be main's markup */
const strip = (h: string) => h
    .replace(/<style>\s*@media \(max-width: [\d.]+px\)[\s\S]*?<\/style>/g, '')
    .replace(/ role="(?:table|rowgroup|row|cell|columnheader)"/g, '')
    .replace(/ class="pbp-text"/g, '')
    .replace(/ pbp-tr"/g, '"')
    .replace(/;--pbp-cols:4"/g, ';"')
    .replace(/ style="--pbp-cols:\d"/g, '');

describe('stacked phone row', () => {
    // strip() drops the stylesheet whole, so pin all of it, and its width per sport: the widths where every measured game
    // stopped being shorter stacked (football below 450 px, basketball controls below 406 px; ClaudeCowork notes/2026-12-07-gop-pbp-text-row)
    test.each([['football', 449.98], ['basketball', 405.98]] as const)('%s: the stylesheet, all under %s px', async (sport, max) => {
        const html = sport === 'football' ? await football('cfb', FOOTBALL[0][1]) : await basketball('nba', BASKETBALL[0][1], true);
        const css = html.match(/<style>[\s\S]*?<\/style>/)![0];
        // one @media block and nothing outside it, so no rule can reach a wider screen
        const body = css.replace(/^<style>\s*/, '').replace(/\s*<\/style>$/, '');
        expect(body.startsWith(`@media (max-width: ${max}px) {`)).toBe(true);
        let depth = 0, end = -1;
        for (let i = 0; i < body.length && end < 0; i++) { if (body[i] === '{') depth++; else if (body[i] === '}' && --depth === 0) end = i; }
        expect(body.slice(end + 1).trim()).toBe('');
        expect(body.match(/@media/g)).toHaveLength(1);
        await expect(body.replace(`${max}px`, '<max>px')).toMatchFileSnapshot('./__pbp_text_row_style__/stylesheet.css');
    });

    test.each(FOOTBALL)('%s PlaysTable: main plus only the roles, hooks and the style', async (league, file) => {
        const html = await football(league, file);
        await expect(strip(html)).toMatchFileSnapshot(snap(`${league}-plays-table`));
        // one stylesheet, before the table it styles, so the grid is known before a row paints
        expect(html.match(/<style>/g)).toHaveLength(1);
        expect(html.indexOf('<style>')).toBeLessThan(html.indexOf('<table'));
        expect(html).toMatch(/<table class="table table-sm table-responsive pbp-tr" style="border-collapse:collapse;--pbp-cols:4" role="table">/);
        // every play row (every seventh play of the game, so every quarter): still one <tr> (the accordion toggles from either line), its six cells, one of them the text;
        // the detail row keeps its id, its roles and its full-width cell, and the summary row's href points at it
        const rows = [...html.matchAll(/<tr role="row" data-period="(\d+)" data-play-row="1" data-bs-toggle="collapse" href="#(play-all-\d+)"[^>]*>([\s\S]*?)<\/tr>/g)];
        expect(rows.length).toBe(footballPlays(file).length);
        for (const [, , id, cells] of rows) {
            expect(cells.match(/<td role="cell"/g)).toHaveLength(6);
            expect(cells.match(/class="pbp-text"/g)).toHaveLength(1);
            expect(html).toMatch(new RegExp(`<tr role="row" data-period="\\d+" data-play-row="1" class="accordion-body collapse" id="${id}">\\s*<td role="cell" colspan="6"`));
        }
        expect(html.match(/<th role="columnheader"/g)).toHaveLength(6);
    });

    test('football without expansion (latest plays) or with a plain caption keeps the same hooks', async () => {
        const latest = await football('cfb', FOOTBALL[0][1], { expandable: false, caption: 'Latest' });
        expect(latest.slice(latest.indexOf('</style>'))).not.toContain('accordion-body');
        expect(latest.match(/<td role="cell" class="pbp-text"/g)?.length).toBe(footballPlays(FOOTBALL[0][1]).length);
        expect(latest).toMatch(/<\/thead>/);
        expect(latest.indexOf('<caption')).toBeLessThan(latest.indexOf('<thead'));
    });

    // the grid is a 1.4fr clock column plus --pbp-cols equal ones, so every row (header and plays) of every table must have
    // exactly --pbp-cols + 1 cells besides its one text cell, or the numbers slide out from under their headers
    test.each([...FOOTBALL.map(([lg, f]) => ['football', lg, f, false] as const), ...BASKETBALL.map(([lg, id]) => ['basketball', lg, id, true] as const)])(
        '%s %s %s (controls %s): every row fits the grid', async (sport, lg, idOrFile, controls) => {
            const html = sport === 'football' ? await football(lg, idOrFile) : await basketball(lg as BasketballLeague, idOrFile, controls);
            const tables = [...html.matchAll(/<table [^>]*--pbp-cols:(\d)[^>]*>([\s\S]*?)<\/table>/g)];
            expect(tables.length).toBeGreaterThan(0);
            for (const [, cols, inner] of tables) {
                const rows = [...inner.matchAll(/<tr role="row"(?![^>]*accordion-body)[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
                expect(rows.length).toBeGreaterThan(1);
                for (const r of rows) {
                    const cells = r.match(/<t[hd] role="(?:cell|columnheader)"[^>]*>/g)!;
                    expect(cells.filter((c) => c.includes('class="pbp-text"'))).toHaveLength(1);
                    expect(cells.length - 1).toBe(Number(cols) + 1);
                }
            }
        });

    test.each(BASKETBALL)('%s period tables: the controls table is main plus only the roles, hooks and the style; the plain one is main', async (lg, id) => {
        const plain = await basketball(lg, id, false);
        expect(plain).toBe(strip(plain));
        expect(plain).not.toContain('pbp-');
        await expect(plain).toMatchFileSnapshot(snap(`${lg}-plain`));
        const html = await basketball(lg, id, true);
        await expect(strip(html)).toMatchFileSnapshot(snap(`${lg}-controls`));
        expect(html.match(/<style>/g)).toHaveLength(1);
        expect(html.indexOf('<style>')).toBeLessThan(html.indexOf('<table'));
        const tables = html.match(/<table [^>]*>/g)!;
        expect(tables.length).toBeGreaterThan(1);
        for (const t of tables) expect(t).toMatch(/pbp-tr.*role="table" style="--pbp-cols:4"/);
        // every play is one row with one text cell; the controls' filter hooks stay on the row
        const rows = html.match(/<tr role="row"[^>]*>(?:(?!<\/tr>)[\s\S])*<\/tr>/g)!.filter((r) => !r.includes('<th'));
        expect(rows.length).toBe(bball(lg, id).plays.length);
        for (const r of rows) {
            expect(r.match(/<td role="cell"/g)).toHaveLength(6);
            expect(r.match(/class="pbp-text"/g)).toHaveLength(1);
            expect(r).toMatch(/ data-k(?:="[^"]*")? data-team/);
        }
    });
});
