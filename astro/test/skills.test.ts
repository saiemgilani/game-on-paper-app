// Skill scores ('bball-skills', ACC-2026-0511) on the nine public tables of 2025-26, held to the same scores computed in Python (fixtures/README.md: skills-nba-2026.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const FILE = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/skills-nba-2026.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
import { badgeOf, badgePoints, SKILL_COLUMNS, SKILL_WORTH, skillImpacts, SKILLS, skillScores, skillTeams, type SkillTables } from '../src/utils/skills';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

const IMPACT = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/skill-impact-nba-2026.json.gz', import.meta.url))).toString());
const TABLES = FILE.tables as SkillTables, PLAYERS = skillScores(TABLES);
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { sdv.rows.mockReset().mockImplementation(async (_s: unknown, table: string) => (table === 'player_impact' ? IMPACT.rapm : FILE.tables[table])); });
const page = async (query = '', flags = bballOnly('bball-skills')) =>
    container.renderToResponse((await import('../src/pages/nba/players/skills.astro')).default, { request: new Request(`https://gameonpaper.com/nba/players/skills${query}`), locals: { preview: true, flagOverrides: flags } as any });

test('every regular\'s ten skills are the Python study\'s', () => {
    expect(PLAYERS).toHaveLength(362);
    for (const s of SKILLS) for (const p of PLAYERS) expect(p.z[s.key], `${p.name} ${s.label}`).toBeCloseTo(FILE.expected[s.label][p.id], 4);
});
test('few chances are pulled toward average, and a player no table has is average', () => {
    const only = { ...TABLES, player_tracking_pullupshot: TABLES.player_tracking_pullupshot.map((r) => (r.player_id === 1628983 ? { ...r, pull_up_fg3_m: 1, pull_up_fg3_a: 1 } : r)) };
    const before = PLAYERS.find((p) => p.id === '1628983')!, after = skillScores(only).find((p) => p.id === '1628983')!;
    expect(before.name).toBe('Shai Gilgeous-Alexander');
    expect(after.z.pullup).toBeLessThan(before.z.pullup); // one for one is not a 100% shooter
    const gone = skillScores({ ...TABLES, hustle_player: [] });
    for (const p of gone) expect(p.z.hustle).toBe(0);
    expect(skillScores({ ...TABLES, player_stats_base: [] })).toEqual([]);
});
test('badges: the top 3, 10 and 20 percent; a team is its regulars by minutes', () => {
    expect([97, 90, 80, 79.9].map((v) => badgeOf(v)?.key ?? null)).toEqual(['gold', 'silver', 'bronze', null]);
    for (const s of SKILLS) expect(PLAYERS.filter((p) => badgeOf(p.pct[s.key])?.key === 'gold')).toHaveLength(11);
    const teams = skillTeams(PLAYERS), okc = teams.find((t) => t.team === 'OKC')!, own = PLAYERS.filter((p) => p.team === 'OKC');
    expect(teams).toHaveLength(30);
    expect(okc.points).toBe(own.reduce((n, p) => n + badgePoints(p), 0));
    expect(okc.z.disrupt).toBeCloseTo(own.reduce((n, p) => n + p.z.disrupt * p.minutes, 0) / own.reduce((n, p) => n + p.minutes, 0), 9);
    for (const s of SKILLS) expect(Math.min(...teams.map((t) => t.rank[s.key]))).toBe(1);
});
test('the page reads each table once, only its columns; players, badges and teams', async () => {
    const html = await (await page('?season=2026&sort=hustle')).text();
    expect(sdv.rows.mock.calls.map((c) => c[1]).sort()).toEqual(Object.keys(SKILL_COLUMNS).sort());
    for (const [, table, query] of sdv.rows.mock.calls) {
        const { select, limit, ...scope } = query;
        expect(scope, table).toEqual(table === 'hustle_player' ? { season: '2026', season_type: 'regular-season', per_mode: 'totals' } : { season: '2026', season_type: 'Regular Season' });
        // the fixture holds each table's needed columns and no others
        expect(select.split(',').sort(), table).toEqual([...new Set(FILE.tables[table].flatMap((r: object) => Object.keys(r)))].sort());
    }
    expect(html.match(/data-player="/g)).toHaveLength(100);
    expect(html.split('data-player="')[1]).toContain('Mitchell Robinson');
    const badges = await (await page('?season=2026&view=badges')).text();
    expect(badges.match(/data-skill="/g)).toHaveLength(10);
    expect(badges.split('data-skill="oreb"')[1].split('Silver')[0]).toContain('Steven Adams');
    const teams = await (await page('?season=2026&view=teams&sort=rim')).text();
    expect(teams.match(/data-team="/g)).toHaveLength(30);
    const first = [...teams.split('data-team="')[1].split('</tr>')[0].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
    expect(first[1 + SKILLS.findIndex((s) => s.key === 'rim')]).toBe('1');
    for (const h of [html, badges, teams]) expect(withoutRoot(h)).not.toMatch(/NaN|undefined/);
});
test('the expected impact is the Python study\'s for every regular, and its average is the regulars\' own', () => {
    expect(Object.keys(SKILL_WORTH).sort()).toEqual(SKILLS.map((s) => s.key).sort());
    const all = skillImpacts(PLAYERS, IMPACT.rapm);
    expect(all).toHaveLength(362);
    // the study's weights are kept to four places here
    for (const r of all) expect(Math.abs(r.expected - IMPACT.expected[r.player.id]), r.player.name).toBeLessThan(0.002);
    for (const r of all) expect(r.gap).toBeCloseTo(IMPACT.rapm.find((x: any) => String(x.player_id) === r.player.id).rapm - r.expected, 9);
    expect(skillImpacts(PLAYERS, [])).toEqual([]);
    expect(skillImpacts(PLAYERS, IMPACT.rapm.slice(1)).length).toBeGreaterThanOrEqual(361);
});
test('skills and impact: a tab of its own flag, sorted, by team; its RAPM is Plus\'s; off, no tab and no read', async () => {
    const ON = bballOnly('bball-skills', 'bball-skill-impact', 'bball-impact'), reads = () => sdv.rows.mock.calls.map((c) => c[1]);
    const html = await (await page('?season=2026&view=impact', ON)).text(), names = [...html.split('id="skills-impact"')[1].matchAll(/data-player="(\d+)"/g)].map((m) => m[1]);
    expect(names).toHaveLength(362);
    expect(names[0]).toBe('203999'); // Nikola Jokić
    expect(reads()).toContain('player_impact');
    const gap = await (await page('?season=2026&view=impact&sort=gap', ON)).text(), gaps = [...gap.split('id="skills-impact"')[1].split('</table>')[0].matchAll(/numeral">([^<]*)<\/td>\s*<\/tr>/g)].map((m) => Number(m[1]));
    expect(gaps).toEqual([...gaps].sort((a, b) => b - a));
    const okc = PLAYERS.filter((p) => p.team === 'OKC');
    expect((await (await page(`?season=2026&view=impact&team=${okc[0].teamId}`, ON)).text()).match(/data-player="/g)).toHaveLength(okc.length);
    // the first season with every measure is 2017-18
    expect(await (await page('?season=2017&view=impact', ON)).text()).not.toContain('2016-17');
    for (const h of [html, gap]) expect(withoutRoot(h)).not.toMatch(/NaN|undefined/);
    sdv.rows.mockClear();
    const locked = await (await page('?season=2026&view=impact', { ...ON, 'gop-plus': true, 'plus-teasers': true })).text();
    expect(locked).not.toContain('id="skills-impact"');
    expect(reads()).toEqual([]);
    for (const flags of [bballOnly('bball-skills', 'bball-impact'), bballOnly('bball-skills', 'bball-skill-impact')]) {
        const off = await (await page('?season=2026&view=impact', flags)).text();
        expect(off).not.toMatch(/href="[^"]*view=impact/);
        expect(off).toContain('id="skills-board"');
    }
    expect(reads()).not.toContain('player_impact');
    sdv.rows.mockImplementation(async (_s: unknown, table: string) => (table === 'player_impact' ? [] : FILE.tables[table]));
    expect(await (await page('?season=2026&view=impact', ON)).text()).toContain('id="skills-impact-empty"');
});
test('a team\'s regulars are all listed; no rows is said; a failed read is a 503; off, no page and no read', async () => {
    const okc = PLAYERS.filter((p) => p.team === 'OKC');
    expect((await (await page(`?season=2026&team=${okc[0].teamId}`)).text()).match(/data-player="/g)).toHaveLength(okc.length);
    sdv.rows.mockResolvedValue([]);
    expect(await (await page()).text()).toContain('id="skills-empty"');
    // one table with no rows is not a scored season
    sdv.rows.mockImplementation(async (_s: unknown, table: string) => (table === 'player_tracking_drives' ? [] : FILE.tables[table]));
    expect((await page('?season=2026')).status).toBe(503);
    sdv.rows.mockRejectedValue(new Error('503'));
    expect((await page()).status).toBe(503);
    sdv.rows.mockClear();
    await expect(page('', bballOnly())).rejects.toThrow('/404'); // the container can't serve the rewrite target
    expect(sdv.rows).not.toHaveBeenCalled();
});
