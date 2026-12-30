import { afterEach, expect, test, vi } from 'vitest';
import { seatsOf } from '../src/utils/seatRecord';
import { seatCells, seatsNote } from '../src/utils/adminCustomersTab';
import { reserveRead } from '../src/resources/seasonReadReservation';
import { runProDigest } from '../src/resources/pro';
import { SESSION } from './helpers/memKV';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

afterEach(() => {
    vi.restoreAllMocks();
    SESSION.m.clear();
});

test('a claim must have a positive, whole-second, representable expiry before it touches the bucket', async () => {
    const get = vi.fn(async () => null);
    const put = vi.fn(async (key: string, body: string) => ({ key, size: body.length, etag: 'fresh' }));
    const bucket = { get, put } as unknown as R2Bucket;
    for (const seconds of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
        expect(await reserveRead(bucket, 'ac'.repeat(32), seconds)).toBeNull();
    }
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(await reserveRead(bucket, 'ac'.repeat(32), 1)).toBeTypeOf('function');
    expect(put).toHaveBeenCalledOnce();
});

test('contract conflicts compare the UTC days visible in the seat table across offset changes', () => {
    const roster = (later: string) => {
        const entries = ['2027-04-01T23:30:00-04:00', later].map((expires, i) => ({
            email: 'seat' + i + '@example.org', raw: { tier: 'program', team: 'State', contract: 'State 2027', expires },
        }));
        const seats = seatsOf(entries, Date.parse('2027-03-01'));
        return { days: seats.map(s => seatCells(s)[4]), text: seatsNote({ seats, capped: false, seatsUnread: 0 }) };
    };
    const same = roster('2027-04-02T05:30:00+02:00');
    expect(same.days).toEqual(['2027-04-02', '2027-04-02']);
    expect(same.text).not.toContain('different end dates');
    const split = roster('2027-04-01T23:30:00+02:00');
    expect(split.days).toEqual(['2027-04-02', '2027-04-01']);
    expect(split.text).toContain('different end dates under the same contract (State 2027)');
});

test('overlapping filter pages issue one digest attempt per subscriber even if delivery is uncertain', async () => {
    const people = ['first@example.org', 'next@example.org', 'last@example.org'];
    for (const email of people) {
        await SESSION.put('pro:ent:' + email, JSON.stringify({ tier: 'pro', addons: ['portal'], expires: '2099-01-01' }));
        await SESSION.put('pro:filters:' + email, JSON.stringify({ pos: 'WR' }));
    }
    const keys = people.map(email => ({ name: 'pro:filters:' + email }));
    const list = vi.spyOn(SESSION, 'list')
        .mockResolvedValueOnce({ keys: keys.slice(0, 2), list_complete: false, cursor: 'second' } as any)
        .mockResolvedValueOnce({ keys, list_complete: true });
    const attempts: string[] = [];
    const sent = await runProDigest('2026-12-01', '2026-12-10', 'https://gameonpaper.com', async message => {
        attempts.push(message.to);
        return message.to !== people[0];
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(attempts).toEqual(people);
    expect(sent).toBe(2);
});
