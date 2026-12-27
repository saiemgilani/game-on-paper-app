/** The prediction tracker's Games filters (ACC-2026-0659): what they offer, what they keep, and that they come before the 1,000-game cut. */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import PredictionTrackerRoute from '../src/components/routes/PredictionTrackerRoute.astro';
import { readTrackerConferences } from '../src/resources/predictions';
import { filterGames } from '../src/utils/predictionFilter';
import type { PredictionLeague, PredictionRecord } from '../src/utils/predictionScores';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const reads = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', async (original) => ({ ...(await original<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: reads }));
const reference = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/nbaShots', async (original) => ({ ...(await original<typeof import('../src/resources/nbaShots')>()), retrieveConferenceRows: reference }));
afterEach(() => { reads.mockReset(); reference.mockReset(); vi.restoreAllMocks(); });

const TEAM = { UGA: '61', BAMA: '333', OSU: '194', MICH: '130' } as const;
type Abbr = keyof typeof TEAM;
/** Georgia at Alabama late on a Saturday: Sunday in UTC, Saturday on the page. */
const game = (gameId: string, away: Abbr, home: Abbr, kickoff: string, league: PredictionLeague = 'cfb'): PredictionRecord => ({
    v: 1, league, season: 2026, seasonType: 2, week: 5, gameId, kickoff, home: { id: TEAM[home], abbr: home }, away: { id: TEAM[away], abbr: away },
    neutral: false, margin: 3.5, pHome: 0.6, basis: 2026, at: Date.parse(kickoff) - 86_400_000,
});
const records = [game('1', 'UGA', 'BAMA', '2026-10-04T00:30:00Z'), game('2', 'MICH', 'OSU', '2026-11-28T17:00:00Z'), game('3', 'OSU', 'UGA', '2026-10-10T20:00:00Z')];
const conferences = new Map([['61', 'SEC'], ['333', 'SEC'], ['194', 'Big Ten'], ['130', 'Big Ten']]);
const pick = (q: string, from = conferences) => filterGames(records, new URLSearchParams(q), from, (_, abbr) => `${abbr} name`);
const ids = (q: string) => pick(q).games.map((g) => g.gameId);

describe('the filters', () => {
    test('the choices are the season\'s own, and a day is Eastern', () => {
        const f = pick('');
        expect(f.conferences).toEqual([{ value: 'big-ten', label: 'Big Ten' }, { value: 'sec', label: 'SEC' }]);
        expect(f.teams.map((t) => t.label)).toEqual(['BAMA name', 'MICH name', 'OSU name', 'UGA name']);
        expect(f.dates[0]).toEqual({ value: '2026-11-28', label: 'Sat, Nov 28, 2026' });
        expect(f.dates.map((d) => d.value)).toEqual(['2026-11-28', '2026-10-10', '2026-10-03']);
    });
    test('each one, all of them together, and values no game has', () => {
        expect(ids('')).toEqual(['2', '3', '1']);
        expect(ids('conference=sec')).toEqual(['3', '1']);
        expect(ids('team=61')).toEqual(['3', '1']);
        expect(ids('date=2026-10-03')).toEqual(['1']);
        expect(ids('conference=big-ten&team=61&date=2026-10-10')).toEqual(['3']);
        expect(ids('conference=big-ten&team=333')).toEqual([]);
        for (const q of ['conference=xfl', 'team=9999', 'date=2020-01-01', 'date=<b>']) expect([ids(q), pick(q).picked], q).toEqual([['2', '3', '1'], { conference: '', team: '', date: '' }]);
        expect(pick('conference=sec', new Map())).toMatchObject({ conferences: [], picked: { conference: '' } });
    });
});

describe('the page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const page = (q: string, props: Record<string, unknown> = {}) => container.renderToString(PredictionTrackerRoute, {
        props: { league: 'cfb', season: 2026, records, conferences, ...props } as any, request: new Request(`https://gameonpaper.com/predictions${q}`), locals: { league: 'cfb', preview: true } as App.Locals,
    });
    const listed = (h: string) => [...(h.split('id="prediction-games"')[1] ?? '').matchAll(/href="[^"]*\/game\/(\d+)"/g)].map((m) => m[1]);
    test('the table keeps the picked games and the form keeps the season and the pick', async () => {
        const h = await page('?season=2026&team=61');
        expect(listed(h)).toEqual(['3', '1']);
        expect(h).toContain('<option value="61" selected>');
        expect(h).toMatch(/<input type="hidden" name="season" value="2026"/);
        expect(h).toContain('action="/predictions#games"');
        const none = await page('?conference=big-ten&team=333');
        expect(none).toContain('id="prediction-games-none"');
        expect(none).toContain('id="prediction-filter"');
        expect(none).not.toContain('id="prediction-games"');
    });
    test('an old game is found past the cut', async () => {
        const many = [...records, ...Array.from({ length: 1000 }, (_, i) => game(String(1000 + i), 'MICH', 'OSU', '2026-12-05T17:00:00Z'))];
        expect(listed(await page('', { records: many }))).not.toContain('1');
        expect(listed(await page('?team=333', { records: many }))).toEqual(['1']);
    });
    test('a league without conferences, or a failed read, has no such menu', async () => {
        for (const c of [undefined, null]) expect(await page('', { conferences: c })).not.toContain('name="conference"');
        const nba = await page('', { league: 'nba', conferences: undefined, records: [{ ...game('9', 'UGA', 'BAMA', '2026-12-05T17:00:00Z', 'nba'), home: { id: '17', abbr: 'BKN' }, away: { id: '2', abbr: 'BOS' } }] });
        expect(nba).toContain('Brooklyn Nets');
        expect(nba).not.toContain('name="conference"');
    });
});

test('the conferences: football from its season table, college basketball from the reference, null when a read fails', async () => {
    reads.mockResolvedValue([{ team_id: 61, conference: 'SEC' }, { team_id: 87, conference: null }]);
    reference.mockResolvedValue({ teams: [{ team_id: '130', conference_id: 'mbb:b1g' }, { team_id: '1', conference_id: 'mbb:gone' }], groups: [{ group_id: 'mbb:b1g', short_name: 'Big Ten' }] });
    expect([...(await readTrackerConferences('cfb', 2026, records))!]).toEqual([['61', 'SEC']]);
    expect([...(await readTrackerConferences('mbb', 2027, records))!]).toEqual([['130', 'Big Ten']]);
    reads.mockReset();
    expect((await readTrackerConferences('cfb', 2026, []))!.size).toBe(0);
    expect(reads).not.toHaveBeenCalled();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const read of [reads, reference]) read.mockRejectedValue(new Error('down'));
    expect([await readTrackerConferences('cfb', 2026, records), await readTrackerConferences('wbb', 2027, records)]).toEqual([null, null]);
});
