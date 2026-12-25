// The lineup builder ('bball-lineup-builder', ACC-2026-0513 and 0514) on the real NBA ratings of December 21, 2026 (fixtures/README.md:
// daily-impact-update.json.gz): 638 rated players, 499 of them with a game this season.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const U = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/daily-impact-update.json.gz', import.meta.url))).toString()).nba;
const STYLES = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/lineup-builder-styles-2027.json.gz', import.meta.url))).toString());
const SKILL_TABLES = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/skills-nba-2026.json.gz', import.meta.url))).toString()).tables;
const sdv = vi.hoisted(() => ({ skills: vi.fn(), update: vi.fn(), styles: vi.fn(), rows: vi.fn() }));
vi.mock('../src/resources/currentImpact', async (orig) => ({ ...(await orig<typeof import('../src/resources/currentImpact')>()), retrieveImpactUpdate: (...a: unknown[]) => sdv.update(...a) }));
vi.mock('../src/resources/playStyles', async (orig) => ({ ...(await orig<typeof import('../src/resources/playStyles')>()), retrieveSeasonStyles: (...a: unknown[]) => sdv.styles(...a) }));
vi.mock('../src/resources/skills', async (orig) => ({ ...(await orig<typeof import('../src/resources/skills')>()), retrieveSkillTables: (...a: unknown[]) => sdv.skills(...a) }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => sdv.rows(...a) }));
import { bestFifths, bestFives, builderPool, buildLineup, lineupId, parseLineupIds } from '../src/utils/lineupBuilder';
import { prepareLineupBuilder } from '../src/routes/basketball/lineupBuilder';
import { skillScores } from '../src/utils/skills';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

const POOL = builderPool(U, []);
const TOP = POOL.slice(0, 5).map((p) => p.id);

describe('the pool', () => {
    test('zero is the average possession, whatever constant the file carries', () => {
        const byId = new Map(U.now.map((r: any) => [r.player_id, r]));
        const mean = (k: 'offense' | 'defense', w: string) => POOL.reduce((n, p) => n + p[k] * (byId.get(p.id) as any)[w], 0) / POOL.reduce((n, p) => n + (byId.get(p.id) as any)[w], 0);
        expect(POOL).toHaveLength(499);
        expect(mean('offense', 'off_poss')).toBeCloseTo(0, 3); // the few rated players with no name are in the average and not in the pool
        expect(mean('defense', 'def_poss')).toBeCloseTo(0, 3);
        const lifted = builderPool({ ...U, now: U.now.map((r: any) => ({ ...r, o_current_impact: r.o_current_impact + 0.9 })) }, []);
        expect(lifted[0].net).toBeCloseTo(POOL[0].net, 9);
        for (let i = 1; i < POOL.length; i++) expect(POOL[i - 1].net).toBeGreaterThanOrEqual(POOL[i].net);
    });
});

describe('a lineup', () => {
    test('is its players added up; the best fifth for four is the best player left', () => {
        const five = buildLineup(POOL, TOP);
        expect(five.net).toBeCloseTo(POOL.slice(0, 5).reduce((n, p) => n + p.net, 0), 10);
        expect(five.offense + five.defense).toBeCloseTo(five.net, 10);
        expect(bestFifths(POOL, TOP.slice(0, 4), null)[0].id).toBe(TOP[4]);
        const team = POOL.find((p) => p.team)!.team;
        const own = bestFifths(POOL, TOP.slice(0, 4), team);
        expect(own.length).toBeGreaterThan(5);
        expect(own.every((p) => p.team === team && !TOP.slice(0, 4).includes(p.id))).toBe(true);
    });
    test('the notes name what the sum leaves out, only for a full five', () => {
        const styled = builderPool(U, TOP.map((player_id) => ({ player_id, off_archetype: 'primary ball handler', def_archetype: 'guard defender' })));
        expect(buildLineup(styled, TOP).notes).toEqual(['5 primary ball handlers: there is one ball, and the sum does not take that off.', 'No spot-up or off-ball shooter.', 'No big-man defender.']);
        expect(buildLineup(styled, TOP.slice(0, 4)).notes).toEqual([]);
    });
    test('?ids= is five distinct ids at most, and the producer\'s lineup id sorts them as numbers', () => {
        expect(parseLineupIds('2544, 1630162,x,2544,0,-1,3,4,5,6')).toEqual([2544, 1630162, 3, 4, 5]);
        expect(parseLineupIds(null)).toEqual([]);
        expect(lineupId([1630162, 2544, 201939])).toBe('2544-201939-1630162');
    });
});

describe('the best fives on a roster', () => {
    const styled = builderPool(U, STYLES);
    // the slow way, apart from the page's: every five of the roster by bit pattern
    const every = (team: string, held: number[]) => {
        const own = styled.filter((p) => p.team === team || held.includes(p.id)), out: number[][] = [];
        for (let bits = 0; bits < 2 ** own.length; bits++) {
            let n = 0;
            for (let b = bits; b; b &= b - 1) n++;
            if (n !== 5) continue;
            const ids = own.filter((_, i) => bits & (1 << i)).map((p) => p.id);
            if (held.every((h) => ids.includes(h))) out.push(ids);
        }
        return out;
    };
    test.each(['net', 'offense', 'defense'] as const)('by %s, with every role filled or any five, they are the highest of every five there is', (by) => {
        for (const team of ['DEN', 'BOS']) for (const covered of [true, false]) {
            const roster = styled.filter((p) => p.team === team), held = [roster[3].id];
            const all = every(team, held).map((ids) => buildLineup(styled, ids)).filter((f) => !covered || (f.notes.length === 0 && f.players.filter((p) => p.role === null || p.role === 'primary ball handler').length < 3)).map((f) => f[by]).sort((a, b) => b - a);
            const best = bestFives(styled, held, team, by, covered);
            expect(best.map((f) => f[by].toFixed(6))).toEqual(all.slice(0, 5).map((v) => v.toFixed(6)));
            for (const f of best) {
                expect(new Set(f.players.map((p) => p.id)).size).toBe(5);
                expect(f.players.some((p) => p.id === held[0])).toBe(true);
                if (covered) expect(f.notes).toEqual([]);
            }
        }
    });
    test('a fifth by skill is ranked by the score, regulars only', () => {
        const skills = skillScores(SKILL_TABLES), got = bestFifths(POOL, TOP.slice(0, 4), null, 'rim', skills);
        expect(got).toHaveLength(10);
        expect(got.map((p) => p.skill)).toEqual([...got.map((p) => p.skill!)].sort((a, b) => b - a));
        expect(got[0].skill).toBe(Math.max(...skills.filter((s) => POOL.some((p) => p.id === Number(s.id)) && !TOP.slice(0, 4).includes(Number(s.id))).map((s) => s.pct.rim)));
        expect(bestFifths(POOL, TOP.slice(0, 4), null, 'rim', [])).toEqual([]);
    });
});

describe('/nba/lineups/build', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        for (const f of Object.values(sdv)) f.mockReset();
        sdv.update.mockResolvedValue(U); sdv.skills.mockResolvedValue(SKILL_TABLES); sdv.styles.mockResolvedValue([]); sdv.rows.mockResolvedValue([]);
    });
    const page = async (query = '', overrides: Record<string, boolean> = {}) => {
        const { default: Page } = await import('../src/pages/nba/lineups/build.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/nba/lineups/build${query}`), locals: { preview: true, flagOverrides: { ...bballOnly('bball-lineup-builder', 'bball-current-impact'), ...overrides } } as any });
    };
    test('empty, four and five: the picker, the fifths, then the five with its own season', async () => {
        expect(await (await page()).text()).toContain('Pick a team, then a player');
        const four = await (await page(`?ids=${TOP.slice(0, 4).join(',')}`)).text();
        expect(four.match(/data-fifth="/g)).toHaveLength(10);
        expect(four).toContain('So far, 4 of 5');
        expect(sdv.rows).not.toHaveBeenCalled();
        sdv.rows.mockResolvedValue([{ minutes: 101.4, poss: 212, off_rtg: 120, def_rtg: 108, net_rtg: 12 }]);
        const five = await (await page(`?ids=${TOP.join(',')}`)).text();
        expect(sdv.rows.mock.calls[0][2]).toMatchObject({ n_players: '5', lineup_id: lineupId(TOP) });
        expect(five).toMatch(/Together in 2026-27[\s\S]*\+12\.0[\s\S]*212/);
        expect(five).not.toContain('id="lineup-builder-fifth"');
        expect(five).not.toMatch(/data-player="[^"]*"[\s\S]{0,400}NaN/);
    });
    test('an id with no rating is dropped; a team narrows the fifths and stays in the links', async () => {
        const team = POOL[0].team;
        const html = await (await page(`?ids=${TOP.slice(0, 4).join(',')},999999999&team=${team}`)).text();
        expect(html.match(/data-player="/g)).toHaveLength(4);
        expect(html).toContain(`Best fifth, ${team}`);
        expect(html).toContain(`&amp;team=${team}`);
    });
    test('a team shows its best fives until four are picked, each a link to that five; the roles choice only when roles are known', async () => {
        sdv.styles.mockResolvedValue(STYLES);
        const html = await (await page('?team=DEN')).text(), board = html.split('id="lineup-builder-fives"')[1].split('</section>')[0];
        expect(board.match(/data-five="/g)).toHaveLength(5);
        expect(board).toMatch(/href="\/nba\/lineups\/build\?ids=\d+,\d+,\d+,\d+,\d+&(amp;|#38;)?team=DEN"/);
        expect(html).toContain('id="lineup-builder-roles"');
        expect(html).toContain('Every role filled: a ball handler');
        const any = await (await page('?team=DEN&all=1&by=defense')).text();
        expect(any).not.toContain('Every role filled: a ball handler');
        expect(any).toMatch(/<option value="[^"]*by=defense[^"]*" selected[^>]*>Defense/);
        expect(await (await page(`?team=DEN&ids=${TOP.slice(0, 4).join(',')}`)).text()).not.toContain('id="lineup-builder-fives"');
        sdv.styles.mockResolvedValue([]);
        const bare = await (await page('?team=DEN')).text();
        expect(bare.match(/data-five="/g)).toHaveLength(5);
        expect(bare).not.toContain('id="lineup-builder-roles"');
        for (const h of [html, any, bare]) expect(withoutRoot(h)).not.toMatch(/NaN|undefined/);
    });
    test('the fifths by skill need the skills flag; a failed read says so and ranks nothing', async () => {
        const q = `?ids=${TOP.slice(0, 4).join(',')}&by=rim`;
        const off = await (await page(q)).text();
        expect(off).not.toContain('Rim protection');
        expect(sdv.skills).not.toHaveBeenCalled();
        const on = await (await page(q, { 'bball-skills': true })).text();
        expect(on).toMatch(/Best fifth: rim protection/);
        expect(on.match(/data-fifth="/g)).toHaveLength(10);
        sdv.skills.mockRejectedValue(new Error('503'));
        const failed = await (await page(q, { 'bball-skills': true })).text();
        expect(failed).toContain('The skill scores are temporarily unavailable.');
        expect(failed).not.toContain('data-fifth=');
    });
    test('off, 404; without Plus once it launches, the card and no read; a failed ratings read, the 503; failed roles, still a page', async () => {
        const prep = (flagOverrides: Record<string, boolean>) => prepareLineupBuilder({ locals: { preview: true, flagOverrides }, url: new URL('https://gameonpaper.com/nba/lineups/build'), response: { headers: new Headers() }, cache: { set: () => {} } } as any);
        expect(await prep(bballOnly())).toEqual({ notFound: true });
        expect(await prep(bballOnly('bball-lineup-builder'))).toEqual({ notFound: true }); // the ratings' own flag is off
        const locked = await (await page(`?ids=${TOP.join(',')}`, { 'gop-plus': true })).text();
        expect(locked).not.toContain('lineup-builder-five');
        expect(sdv.update).not.toHaveBeenCalled();
        sdv.styles.mockRejectedValue(new Error('503'));
        expect((await page()).status).toBe(200);
        sdv.update.mockRejectedValue(new Error('503'));
        expect((await page()).status).toBe(503);
    });
});
