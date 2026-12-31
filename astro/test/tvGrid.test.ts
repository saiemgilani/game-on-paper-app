/** The TV schedule (/tv, /nfl/tv) on ESPN's real scoreboards: college's 2026 title weekend and the NFL's Thanksgiving week and 2025 playoffs. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import type { ESPNScheduleEvent } from '../src/resources/espn';
import { splitDays, tvDays, type TvDay } from '../src/utils/tvGrid';

const board = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/scoreboard-${name}.json.gz`, import.meta.url))).toString()) as ESPNScheduleEvent[];
const all = (days: TvDay[]) => days.flatMap((d) => d.networks.flatMap((n) => n.windows.flat().map((g) => ({ ...g, day: d.key, network: n.name }))));
const find = (days: TvDay[], away: string) => all(days).find((g) => g.away.abbr === away)!;

describe('the TV schedule', () => {
    test('every game is there once, on the day it kicks off in the East', () => {
        for (const name of ['cfb-2026-ccg', 'nfl-2026-w13', 'nfl-2025-post']) {
            const events = board(name), games = all(tvDays(events));
            expect(games.map((g) => g.id).sort()).toEqual(events.map((e) => String(e.id)).sort());
        }
    });
    test("college's title weekend: Friday's and Saturday's games, networks and times", () => {
        const days = tvDays(board('cfb-2026-ccg'));
        expect(days.map((d) => d.label)).toEqual(['Friday, December 4', 'Saturday, December 5']);
        // 01:00Z on December 6 is still Saturday night
        expect(find(days, 'UCLA')).toMatchObject({ day: '2026-12-05', network: 'Fox', time: '8 PM', neutral: true });
        expect(find(days, 'TOL')).toMatchObject({ network: 'ESPN', time: '12 PM' });
        // four games on Saturday, more than any other network
        expect(days[1].networks[0].name).toBe('ABC');
    });
    test("the NFL's Thanksgiving week, and a second network beside the first", () => {
        const days = tvDays(board('nfl-2026-w13'));
        expect(find(days, 'GB')).toMatchObject({ day: '2026-11-25', network: 'Netflix', time: '8 PM' });
        expect(find(days, 'KC')).toMatchObject({ day: '2026-11-26', network: 'NBC', time: '8:20 PM' });
        expect(days.find((d) => d.key === '2026-11-29')!.networks.map((n) => [n.name, n.windows.map((w) => w.length)])).toEqual([['CBS', [3, 1, 0, 0]], ['Fox', [3, 2, 0, 0]], ['NBC', [0, 0, 1, 0]]].sort((a, b) => Number((b[1] as number[]).reduce((x, y) => x + y)) - Number((a[1] as number[]).reduce((x, y) => x + y))));
        expect(find(tvDays(board('nfl-2025-post')), 'LAC')).toMatchObject({ network: 'NBC', also: ['Peacock'] });
    });
    test("no two teams of a week share a name: the NFL's go by nickname", () => {
        const names = all(tvDays(board('nfl-2026-w13'), 'nfl')).flatMap((g) => [g.away.name, g.home.name]);
        expect(new Set(names).size).toBe(names.length);
        expect(names).toContain('Giants');
    });
    test('radio is not a network, a kickoff not set yet stays on its day, and a West Coast game after midnight stays with its night', () => {
        const [e] = board('cfb-2026-ccg'), c = e.competitions[0];
        const at = (date: string, over: object = {}) => tvDays([{ ...e, date, competitions: [{ ...c, ...over }] } as ESPNScheduleEvent]);
        const radio = c.geoBroadcasts!.map((b) => ({ ...b, type: { id: '3', shortName: 'Radio' } }));
        expect(at(e.date, { geoBroadcasts: radio, broadcasts: [] })[0].networks[0].name).toBe('No network listed');
        const tbd = at('2026-12-05T05:00Z', { timeValid: false });
        expect(tbd[0].key).toBe('2026-12-05');
        expect(all(tbd)[0].time).toBeNull();
        const late = at('2026-12-06T05:30Z');
        expect(late[0].key).toBe('2026-12-05');
        expect(all(late)[0]).toMatchObject({ time: '12:30 AM', window: 3 });
    });
    test("the days already over are set apart, and until 5 AM a night's games are still today's", () => {
        const days = tvDays(board('cfb-2026-ccg')), keys = (at: string) => Object.values(splitDays(days, new Date(at))).map((d) => d.map((x) => x.key));
        expect(keys('2026-12-04T20:00Z')).toEqual([['2026-12-04', '2026-12-05'], []]);
        expect(keys('2026-12-05T08:30Z')).toEqual([['2026-12-04', '2026-12-05'], []]);
        expect(keys('2026-12-05T15:00Z')).toEqual([['2026-12-05'], ['2026-12-04']]);
        expect(keys('2026-12-07T15:00Z')).toEqual([[], ['2026-12-04', '2026-12-05']]);
    });
});
