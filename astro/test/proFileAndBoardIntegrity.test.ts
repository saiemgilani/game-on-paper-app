import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { latestBoard, readDownloadUsage, runProDigest, sha256Hex } from '../src/resources/pro';
import { PRO_ANALYST_PDFS_PER_MONTH, PRO_FILES_PER_DAY } from '../src/utils/pro';
import { GET } from '../src/pages/pro/file/[...key]';
import { seatCells, seatsNote } from '../src/utils/adminCustomersTab';
import { seatsOf } from '../src/utils/seatRecord';
import { PRO_BUCKET, SESSION } from './helpers/memKV';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    PRO_BUCKET.m.clear();
    SESSION.m.clear();
});

test.each(['pdf', 'csv'])('last daily slot with one monthly PDF left, %s wins the conditional write', async winner => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00Z'));
    const pro = { tier: 'analyst', email: 'local@example.org' };
    const counter = 'quota/dl/' + await sha256Hex(pro.email) + '.json';
    const pdf = PRO_ANALYST_PDFS_PER_MONTH - 1;
    await PRO_BUCKET.put(counter, JSON.stringify({ day: '2026-12-15', month: '2026-12', n: PRO_FILES_PER_DAY - 1, pdf }));
    const get = PRO_BUCKET.get.bind(PRO_BUCKET);
    vi.spyOn(PRO_BUCKET, 'get').mockImplementation(async key => key === counter ? get(key)
        : { key, size: 3, body: new Response(key.slice(-3)).body } as any);
    const save = PRO_BUCKET.put.bind(PRO_BUCKET);
    // Hold both claims until they have read the same version, then commit
    // in the requested order without relying on worker scheduling.
    const ready = Promise.withResolvers<void>();
    const committed = Promise.withResolvers<void>();
    const put = vi.spyOn(PRO_BUCKET, 'put').mockImplementation(async (...args) => {
        const kind = JSON.parse(args[1]).pdf === pdf ? 'csv' : 'pdf';
        if (kind !== winner) {
            ready.resolve();
            await committed.promise;
            return save(...args);
        }
        await ready.promise;
        const receipt = await save(...args);
        committed.resolve();
        return receipt;
    });
    const results = await Promise.all(['pdf', 'csv'].map(ext =>
        GET({ params: { key: 'pro/2026/players/1.' + ext }, locals: { pro } } as any)));
    const [won, lost] = winner === 'pdf' ? results : results.reverse();
    expect(won.status).toBe(200);
    expect(await won.text()).toBe(winner);
    expect(lost.status).toBe(429);
    expect(lost.headers.has('Content-Disposition')).toBe(false);
    expect(put).toHaveBeenCalledTimes(2);
    expect(await readDownloadUsage(pro.email)).toEqual({ today: PRO_FILES_PER_DAY, pdfs: pdf + Number(winner === 'pdf') });
});

test('missing or unreadable dates leave seats inactive without claiming a known end date', () => {
    const rows = [undefined, 'bad date', '2025-01-01', '2027-02-01'].map((expires, i) => ({
        email: 'test' + i + '@example.org',
        raw: { tier: 'program', contract: 'State', team: i === 3 ? 'A' : 'B', expires },
    }));
    const seats = seatsOf(rows, Date.parse('2026-01-01'));
    const note = seatsNote({ seats, capped: false, seatsUnread: 0 });
    expect(note).toContain('1 seat held now, 1 ended, 2 with unknown end dates.');
    expect(note).not.toContain('different tiers or organizations');
    for (const seat of seats.filter(s => !s.expires || s.expires === 'bad date')) {
        expect(seat.live).toBe(false);
        expect(seatCells(seat)[4]).toEqual([{ label: 'inactive, end date unknown', cls: 'warn' }]);
    }
});

test('invalid board collections fall back for browsing but never select an older cycle for email', async () => {
    const raw = readFileSync(new URL('./fixtures/pro/2026/portal/board.json', import.meta.url), 'utf8');
    const board = JSON.parse(raw);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const patch of [{ entrants: {} }, { entrants: [null] }, { check: 'bad' }, { scarcity: [null] }]) {
        await PRO_BUCKET.put('pro/2027/portal/board.json', JSON.stringify({ ...board, ...patch }));
        expect((await latestBoard(2027))?.season).toBe(2026);
    }
    await PRO_BUCKET.put('pro/2026/portal/board.json', JSON.stringify({ ...board, entrants: {} }));
    await PRO_BUCKET.put('pro/2025/portal/board.json', raw);
    await SESSION.put('pro:filters:local@example.org', '{}');
    await SESSION.put('pro:ent:local@example.org', JSON.stringify({ tier: 'pro', expires: '2099-01-01', addons: ['portal'] }));
    expect((await latestBoard(2026))?.season).toBe(2025);
    const send = vi.fn(async () => true);
    expect(await runProDigest('2026-12-01', '2026-12-10', 'https://gameonpaper.com', send)).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(await latestBoard(2027)).toBeNull();
    expect(log.mock.calls.every(([message]) => message === '[pro] invalid report format')).toBe(true);
});
