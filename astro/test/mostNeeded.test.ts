// The weekly most needed players (resources/mostNeeded.ts): which copy serves, on the file the page shipped with.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { NEEDED_TTL_MS, NEEDED_URL, readNeeded, resetNeeded } from '../src/resources/mostNeeded';
import { isNeededFile, neededTeam, savedNeeded, type NeededFile } from '../src/utils/mostNeeded';

const TEX = 251;
const saved = await savedNeeded();
const [past, current] = Object.keys(saved.seasons).sort();
/** the saved file a week on: the current season only, with Texas's first player gone */
const week = (through: string): NeededFile => {
    const s = structuredClone(saved.seasons[current]);
    s.teams[TEX].rows.shift();
    return { columns: saved.columns, seasons: { [current]: { ...s, through } } };
};
const first = (f: NeededFile, season = current) => neededTeam(f, Number(season), TEX)!.players[0].name;
const answers = (...list: (unknown | number | Error)[]) => {
    const spy = vi.fn(async (_url: string, _init?: RequestInit) => {
        const a = list.length > 1 ? list.shift() : list[0];
        if (a instanceof Error) throw a;
        return typeof a === 'number' ? new Response('', { status: a }) : Response.json(a);
    });
    vi.stubGlobal('fetch', spy);
    return spy;
};
beforeEach(() => { resetNeeded(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the weekly copy of the most needed players', () => {
    test('a later week serves, with the seasons it lacks from the build, and one read an hour', async () => {
        const later = week('2099-01-01'), spy = answers(later);
        const file = await readNeeded(0);
        expect(spy.mock.calls[0][0]).toBe(NEEDED_URL);
        expect(file.seasons[current].through).toBe('2099-01-01');
        expect(first(file)).toBe(later.seasons[current].teams[TEX].rows[0][1]);
        expect(first(file)).not.toBe(first(saved));
        expect(file.seasons[past]).toEqual(saved.seasons[past]);
        await readNeeded(NEEDED_TTL_MS - 1);
        expect(spy).toHaveBeenCalledTimes(1);
        await readNeeded(NEEDED_TTL_MS);
        expect(spy).toHaveBeenCalledTimes(2);
    });
    test("a week older than the build's loses to it; the same day's wins", async () => {
        answers(week('2000-01-01'));
        expect(first(await readNeeded(0))).toBe(first(saved));
        resetNeeded();
        answers(week(saved.seasons[current].through));
        expect(first(await readNeeded(0))).not.toBe(first(saved));
    });
    test.each([['no release yet', 404], ['GitHub down', 503], ['no answer', new Error('timed out')], ['another shape', { columns: ['id'], seasons: {} }], ['a page, not JSON', 'x']])('%s: the copy in the build, and a new try after a minute', async (_, a) => {
        const spy = answers(a);
        expect(await readNeeded(0)).toEqual(saved);
        await readNeeded(59_999);
        expect(spy).toHaveBeenCalledTimes(1);
        await readNeeded(60_000);
        expect(spy).toHaveBeenCalledTimes(2);
    });
    test('a failed re-read keeps the last week read', async () => {
        answers(week('2099-01-01'), 503);
        await readNeeded(0);
        expect((await readNeeded(NEEDED_TTL_MS)).seasons[current].through).toBe('2099-01-01');
    });
    test('the shape check', () => {
        expect(isNeededFile(saved)).toBe(true);
        const broken = (f: (x: any) => void) => { const x = structuredClone(saved); f(x); return isNeededFile(x); };
        expect(broken((x) => { x.columns.reverse(); })).toBe(false);
        expect(broken((x) => { x.seasons = {}; })).toBe(false);
        expect(broken((x) => { x.seasons[current].through = 'None'; })).toBe(false);
        expect(broken((x) => { x.seasons[current].teams = {}; })).toBe(false);
        expect(broken((x) => { x.seasons[current].teams[TEX].rows[0].pop(); })).toBe(false);
        expect(broken((x) => { x.seasons[current].teams[TEX].games = 0; })).toBe(false);
        for (const x of [null, [], 'x', {}]) expect(isNeededFile(x)).toBe(false);
    });
});
