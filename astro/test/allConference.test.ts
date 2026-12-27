// ACC-2026-0605: the all-conference teams on the honors page ('cfb-all-conference'). The table is private, so these run on the made-up one the flag
// evidence job seeds (scripts/lib/local-store-fixtures.mjs), with every count worked out by hand. The real table is held to rosters, schedules and
// the NCAA record book's consensus All-Americans by the script that builds it (python/tools/build_cfb_all_conference.py).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { allConferenceFixture } from '../scripts/lib/local-store-fixtures.mjs';
import Honors from '../src/components/teamtools/Honors.astro';
import HonorsPage from '../src/pages/honors.astro';
import { ALL_CONFERENCE_KEY, forgetAllConference, readAllConference } from '../src/resources/allConference';
import {
    allConferencePick, allConferenceTeam, conferenceSeasons, firstTeamTotals, isAllConference, missingSeasons, schoolFirstTeam, schoolSince, wikipediaUrl, type AllConferenceData,
} from '../src/utils/allConference';
import { withoutRoot } from './helpers/astroRoot';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    return { ...real, env: new Proxy({}, { get: (_, k) => (k === 'PRO_BUCKET' ? { get } : Reflect.get(real.env, k)) }) };
});

const data = allConferenceFixture() as unknown as AllConferenceData;
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

/** `off`: the flag off, so the page is given no table. */
const html = async (path: string, table: AllConferenceData | null | 'off' = data) =>
    withoutRoot(await container.renderToString(Honors, { props: { allConference: table === 'off' ? undefined : table }, request: new Request(`https://gameonpaper.com${path}`), locals: {} as any }));
const text = (part: string) => part.replace(/<(style|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const table = (page: string, id: string) => page.split(`id="${id}"`)[1]?.split('</table>')[0] ?? '';
const rows = (page: string, id: string) => [...(table(page, id).split('<tbody')[1] ?? '').matchAll(/<tr[\s>][\s\S]*?<\/tr>/g)].map((m) => text(m[0]));
const clean = (page: string) => expect(page.replace(/<(style|script)[\s\S]*?<\/\1>/g, '')).not.toMatch(/undefined|NaN|\[object/);

describe('the counts and the address', () => {
    test('first-team players by school, a player at two spots once', () => {
        // Alabama: Alan and Carl in 2024 and in 2025. Georgia: Ben each year, at back and all-purpose
        expect(firstTeamTotals(data, 'sec').map((c) => [c.rank, c.school.name, c.n, c.last])).toEqual([[1, 'Alabama', 4, 2025], [2, 'Georgia', 2, 2025]]);
        expect(firstTeamTotals(data, 'sun-belt').map((c) => [c.rank, c.school.name, c.n])).toEqual([[1, 'App State', 2], [1, 'Troy', 2]]);
        expect(schoolFirstTeam(data, 'georgia').map((p) => [p.season, p.name, p.position])).toEqual([[2025, 'Ben Sample Jr.', 'RB'], [2024, 'Ben Sample Jr.', 'RB']]);
        expect(schoolFirstTeam(data, 'zz')).toEqual([]);
        expect([schoolSince(data, 'alabama'), schoolSince(data, 'troy'), schoolSince(data, 'zz')]).toEqual([2024, 2023, null]);
    });
    test('a team in the order of its best picks, with a column for each selector it has', () => {
        const sec = allConferenceTeam(data, 'sec', 2025), sunBelt = allConferenceTeam(data, 'sun-belt', 2023);
        expect(sec.players.map((p) => [p.name, p.position, p.best])).toEqual([
            ['Alan Sample', 'QB', 1], ['Ben Sample Jr.', 'RB', 1], ['Carl Sample', 'T', 1], ['Ben Sample Jr.', 'All-purpose', 1], ['Ed Sample', 'K', 2], ['Dan Sample', 'LB', 3],
        ]);
        expect(sec.selectors.map(([, name]) => name)).toEqual(['Coaches', 'AP']);
        expect(sunBelt.selectors).toEqual([]);
        expect(sunBelt.players.map((p) => p.by[''])).toEqual([1, 1, 2, 3]);
    });
    test('a conference, a season it has, or the nearest thing to it', () => {
        const pick = (q: string) => allConferencePick(new URLSearchParams(q), data);
        expect(pick('')).toEqual({ conference: 'sec', season: 2025 });
        expect(pick('conference=sun-belt&season=2023')).toEqual({ conference: 'sun-belt', season: 2023 });
        expect(pick('conference=sun-belt&season=2024')).toEqual({ conference: 'sun-belt', season: 2025 });
        expect(pick('conference=zz&season=zz')).toEqual({ conference: 'sec', season: 2025 });
        expect([conferenceSeasons(data, 'sun-belt'), missingSeasons(data, 'sun-belt'), missingSeasons(data, 'sec')]).toEqual([[2025, 2023], [2024], []]);
        expect(wikipediaUrl('2024 All-SEC football team')).toBe('https://en.wikipedia.org/wiki/2024_All-SEC_football_team');
    });
});

describe('the private table', () => {
    const said: string[] = [];
    const now = Date.UTC(2026, 11, 27);
    beforeEach(() => { forgetAllConference(); get.mockReset(); said.length = 0; vi.spyOn(console, 'error').mockImplementation((m) => { said.push(String(m)); }); });
    afterEach(() => { vi.restoreAllMocks(); forgetAllConference(); });
    const holds = (body: string | null) => get.mockImplementation(async () => (body === null ? null : { text: async () => body }));

    test('is not in this repository', () => {
        const root = fileURLToPath(new URL('../../', import.meta.url)), git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
        expect(git('ls-files').split('\n').filter((f) => /all-conference.*\.json$/i.test(f))).toEqual([]);
        // under any name, anywhere: git says yes to ignoring it
        for (const at of ['python/cfb-all-conference.json', 'astro/src/static/cfb-all-conference.json']) expect(git('check-ignore', '--no-index', at).trim()).toBe(at);
    });
    test('is read once in six hours, and the last copy serves while a re-read fails', async () => {
        holds(JSON.stringify(data));
        expect(await readAllConference(now), said.join()).toEqual(data);
        await readAllConference(now + 5 * 3_600_000);
        expect(get.mock.calls).toEqual([[ALL_CONFERENCE_KEY]]);
        get.mockRejectedValue(new Error('down'));
        expect(await readAllConference(now + 7 * 3_600_000)).toEqual(data);
        await readAllConference(now + 7 * 3_600_000 + 30_000);
        expect(get).toHaveBeenCalledTimes(2);
    });
    test('a slow read of the object before the last one does not replace it', async () => {
        const older = { ...data, dump: '2026-11' };
        let finish = (_: string) => {};
        get.mockReturnValueOnce(Promise.resolve({ text: () => new Promise<string>((r) => { finish = r; }) }));
        const slow = readAllConference(now);
        await Promise.resolve();
        holds(JSON.stringify(data));
        expect((await readAllConference(now + 1000))?.dump).toBe('2026-12');
        finish(JSON.stringify(older));
        await slow;
        expect((await readAllConference(now + 2000))?.dump).toBe('2026-12');
    });
    test('missing, broken or in another shape is null, asked for again after a minute', async () => {
        for (const body of [null, '{', '[]', JSON.stringify({ ...data, teams: [] }), JSON.stringify({ ...data, teams: [['sec', 2025, 'x', [[99, 'A B', 'QB', '1']]]] }),
            JSON.stringify({ ...data, schools: [...data.schools.slice(0, 3), { name: 'App State' }] }),
            JSON.stringify({ ...data, teams: [...data.teams.slice(1), ['sun-belt', 2023, 'x', [[2, 'A B', 'Waterboy', '1']]]] })]) {
            forgetAllConference();
            holds(body);
            expect(await readAllConference(now), String(body)).toBeNull();
        }
        forgetAllConference();
        said.length = 0;
        holds('Private Name is not JSON');
        await readAllConference(now);
        expect(said).toEqual(['[all-conference] not JSON']);
        holds(JSON.stringify(data));
        expect(await readAllConference(now + 30_000)).toBeNull();
        expect(await readAllConference(now + 61_000)).toEqual(data);
        expect([isAllConference(data), isAllConference(null), isAllConference({})]).toEqual([true, false, false]);
    });
    test('the route reads it only with the flag on, and does not keep a page without it', async () => {
        const page = async (on: boolean) => {
            const r = await container.renderToResponse(HonorsPage, {
                request: new Request('https://gameonpaper.com/honors?award=all-conference'), locals: { preview: false, flagOverrides: { 'cfb-honors': true, 'cfb-all-conference': on } } as any, partial: false,
            });
            return { h: await r.text(), kept: r.headers.get('Cache-Control') !== 'no-store' };
        };
        holds(JSON.stringify(data));
        expect((await page(false)).h).toContain('all-conference teams are not covered');
        expect(get).not.toHaveBeenCalled();
        const shown = await page(true);
        expect(shown.h).toContain('2025 SEC All-Conference Team');
        expect(shown.kept).toBe(true);
        forgetAllConference();
        holds(null);
        const without = await page(true);
        expect(without.h).toContain('All-conference teams are unavailable right now.');
        expect(without.kept).toBe(false);
    });
});

describe('the page', () => {
    const team = '/honors?award=all-conference';
    test('a conference\'s team: who picked each player, his page, the board beside it and the credit', async () => {
        const h = await html(team);
        clean(h);
        expect(text(table(h, 'honors-conference-team').split('</thead>')[0])).toMatch(/Player Pos\. School C Coaches AP AP$/);
        expect(rows(h, 'honors-conference-team')).toHaveLength(6);
        expect(rows(h, 'honors-conference-team')[0]).toMatch(/^Alan Sample QB .*Alabama 1st 1st$/);
        expect(rows(h, 'honors-conference-team')[4]).toMatch(/^Ed Sample K .*Alabama 2nd$/);
        expect(h).toContain('href="/players/9000001?season=2025">Alan Sample<');
        expect(rows(h, 'honors-conference-schools').map((r) => r.replace(/^(\d+) .* (\d+) (\d+)$/, '$1 $2 $3'))).toEqual(['1 4 2025', '2 2 2025']);
        expect(h).toContain('href="https://en.wikipedia.org/wiki/2025_All-SEC_football_team"');
        expect(h).toContain('href="https://creativecommons.org/licenses/by-sa/4.0/"');
        expect(h).not.toContain('id="honors-winners"');
        // the pages of the other seasons counted, and what the table lacks
        expect(text(h.split('id="honors-credit"')[1].split('</p>')[0])).toContain('in the school counts, its pages for 2024 , rearranged');
        expect(h).toContain('href="https://en.wikipedia.org/wiki/2024_All-SEC_football_team"');
        expect(h).toContain('Missing is the Sun Belt in 2024.');
        const sunBelt = await html(`${team}&conference=sun-belt&season=2023`);
        expect(sunBelt).toContain('2023 to 2025, without 2024.');
        expect(rows(sunBelt, 'honors-conference-team').at(-1)).toMatch(/^Ian Sample P .*App State 3rd$/);
    });
    test('a school\'s own list, from the first season it can be on, for one with no national honor too', async () => {
        const troy = await html('/honors?school=troy'), alabama = await html('/honors?school=alabama');
        for (const h of [troy, alabama]) { clean(h); expect(h).toContain('Missing is the Sun Belt in 2024.'); expect(h).toContain('href="https://creativecommons.org/licenses/by-sa/4.0/"'); }
        expect(rows(troy, 'honors-own-conference')).toEqual(['2025 Fred Sample QB Sun Belt Sun Belt', '2023 Fred Sample QB Sun Belt Sun Belt']);
        expect(text(troy.split('id="honors-own-summary"')[1].split('</p>')[0])).toMatch(/2 first-team all-conference selections since 2023\.$/);
        expect(rows(alabama, 'honors-own-conference')).toHaveLength(4);
        expect([...troy.split('id="honors-credit"')[1].matchAll(/wiki\/([^"]+)"/g)].map((m) => m[1])).toEqual(['2025_Sun_Belt_Conference_football_season', '2023_Sun_Belt_Conference_football_season']);
    });
    test('with the flag off nothing of it is there, and its address is the default page', async () => {
        const off = await html(team, 'off'), plain = await html('/honors', 'off');
        const same = (h: string) => h.replace(/<option value="[^"]*"/g, '<option').replace(/all-conference&?[^"]*"/g, '"');
        expect(rows(off, 'honors-winners')).toEqual(rows(plain, 'honors-winners'));
        expect(text(same(off).split('<h1')[1].split('</main>')[0])).toBe(text(same(plain).split('<h1')[1].split('</main>')[0]));
        for (const h of [off, plain, await html('/honors?school=alabama', 'off')]) expect(h).not.toMatch(/cfb-all-conference|All-Conference|Wikipedia|honors-credit/);
        expect(plain).toContain('all-conference teams are not covered');
    });
    test('without the table the page says so only to a reader who asked for it', async () => {
        const h = await html(team, null);
        expect(h).toContain('id="honors-conference-unavailable"');
        // no other honor stands in for it, and the menu says what was asked for
        expect(h).not.toMatch(/id="honors-(winners|note)"/);
        expect([...h.matchAll(/<option[^>]* selected[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['All-Conference', 'All Schools']);
        expect(await html('/honors', null)).not.toMatch(/honors-conference-unavailable|All-Conference/);
    });
});
