import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { PRO_BUCKET } from './helpers/memKV';
import { seatsNote } from '../src/utils/adminCustomersTab';
import { seatsOf } from '../src/utils/seatRecord';
import { describeFilters, digestEntrants, digestText, parseBoardFilters } from '../src/utils/pro';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

afterEach(() => {
    PRO_BUCKET.m.clear();
    vi.restoreAllMocks();
});

test('a disconnect during the quota write closes the report and preserves the committed debit', async () => {
    const { GET } = await import('../src/pages/pro/file/[...key]');
    const key = 'pro/2026/portal/board.csv';
    const size = readFileSync(new URL('./fixtures/pro/2026/portal/board.csv', import.meta.url)).byteLength;
    const controller = new AbortController();
    const request = new Request('https://gameonpaper.com/pro/file/' + key, { signal: controller.signal });
    const cancel = vi.fn();
    vi.spyOn(PRO_BUCKET, 'get').mockResolvedValueOnce({ key, size, body: new ReadableStream({ cancel }) } as any);
    const save = PRO_BUCKET.put.bind(PRO_BUCKET);
    const put = vi.spyOn(PRO_BUCKET, 'put').mockImplementationOnce(async (...args) => {
        const receipt = await save(...args);
        controller.abort();
        return receipt;
    });
    const pro = { email: 'coach@example.edu', tier: 'pro', addons: ['portal'] };
    const result = await GET({ params: { key }, locals: { pro }, request } as any);
    expect(result.status).toBe(499);
    expect(result.body).toBeNull();
    expect(result.headers.has('Content-Disposition')).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledOnce();
    expect(PRO_BUCKET.m.size).toBe(1);
    expect(JSON.parse([...PRO_BUCKET.m.values()][0].v)).toMatchObject({ n: 1, pdf: 0 });
});

test('older listings disclose unknown add-ons only for live seats without inventing a conflict', () => {
    const raw = { team: 'State', tier: 'program', contract: 'State 2027', expires: '2027-04-01' };
    const [seat] = seatsOf([{ email: 'seat@example.edu', raw }], Date.parse('2027-03-01'));
    const legacy = { ...seat, addons: undefined };
    const ended = { ...legacy, live: false };
    const note = (seats: typeof seat[]) => seatsNote({ seats, capped: false, seatsUnread: 0 });
    expect(note([seat, ended])).not.toContain('Add-on details');
    expect(note([seat, legacy, ended])).toContain('Add-on details are unknown for 1 active seat.');
    expect(note([legacy, legacy, seat])).toContain('Add-on details are unknown for 2 active seats.');
    expect(note([seat, legacy])).not.toContain('different add-ons');
});

test('a fractional minimum is the same in the saved description, selection and email', () => {
    const { entrants } = JSON.parse(readFileSync(new URL('./fixtures/pro/2026/portal/board.json', import.meta.url), 'utf8'));
    const filters = parseBoardFilters({ pos: 'WR', metric: 'rec_EPAplay', min: 78.25 });
    const rows = digestEntrants(entrants, '2026-12-02', '2026-12-03', filters);
    expect(rows.map(e => e.name)).toEqual(['Fixture Entrant 20']);
    expect(describeFilters(filters)).toBe('WR, EPA per target band 78.25+');
    expect(digestText(rows, filters, 'https://gameonpaper.com')).toContain('(WR, EPA per target band 78.25+)');
});
