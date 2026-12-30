import { afterEach, expect, test, vi } from 'vitest';
import { PRO_BUCKET } from './helpers/memKV';
import { parseAccount } from '../src/utils/account';
import { isPlusPageWithheld, PLUS_MARK, plusMark } from '../src/utils/plus';
import { claimExport, exportQuotaKey, readExportUsage, refundExport } from '../src/resources/plus';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

afterEach(() => {
    vi.restoreAllMocks();
    PRO_BUCKET.m.clear();
});

test('link eligibility follows the request URL, including queries before anchors', () => {
    const flagOverrides = { nba: true, wnba: true, mbb: true, wbb: true, 'bball-leaderboards-v2': true,
        'bball-league-shots': true, 'bball-draft-board': true, 'gop-plus': false };
    const launched = { flagOverrides: { ...flagOverrides, 'gop-plus': true } };
    for (const href of ['/nba/leaderboards?board=lineups#team', '/wnba/shots#chart',
        '/mbb/draft?view=seasons#year', '/wbb/leaderboards?board=impact#player']) {
        expect(isPlusPageWithheld(href, { flagOverrides }), href).toBe(true);
        expect(isPlusPageWithheld(href, { flagOverrides, preview: true })).toBe(false);
        expect(plusMark(href, launched)).toBe(PLUS_MARK);
    }
    for (const href of ['/nba/leaderboards#team?board=lineups', '/mbb/draft?view=seasons%23year']) {
        expect(isPlusPageWithheld(href, { flagOverrides })).toBe(false);
        expect(plusMark(href, launched)).toBe('');
    }
});

test('account recovery preserves valid provider days and ignores malformed names and dates', () => {
    expect(parseAccount({ name: {}, providers: { google: '2026-02-29', email: '2024-02-29' } }))
        .toEqual({ providers: { email: '2024-02-29' } });
    expect(parseAccount({ name: ' Sam ', providers: { email: '2026-13-02' } })).toEqual({ name: 'Sam' });
});

const viewer = 'local-viewer';
const day = '2026-04-05';
const now = new Date(day);

test('a broken counter or a newer UTC day never becomes a fresh export allowance', async () => {
    const key = await exportQuotaKey(viewer);
    const write = vi.spyOn(PRO_BUCKET, 'put');
    for (const value of ['{', 'null', '{}', ...[-1, 0.5, '2', null].map(n => JSON.stringify({ day, n })),
        JSON.stringify({ day: '2026-02-29', n: 3 }), JSON.stringify({ day: '2026-04-06', n: 3 })]) {
        await PRO_BUCKET.put(key, value);
        write.mockClear();
        expect(await claimExport(viewer, now)).toBe('busy');
        await expect(readExportUsage(viewer, now)).rejects.toThrow();
        await refundExport(viewer, now);
        expect(write).not.toHaveBeenCalled();
    }
});

test('an ambiguous export acknowledgment cannot issue a file or charge a second time', async () => {
    const put = vi.spyOn(PRO_BUCKET, 'put').mockResolvedValueOnce({ key: 'other', etag: 'v2', size: 26 });
    expect(await claimExport(viewer, now)).toBe('busy');
    expect(put).toHaveBeenCalledTimes(1);
});
