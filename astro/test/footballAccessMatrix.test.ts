import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PRO_BUCKET, SESSION } from './helpers/memKV';
import { GET as exportGame } from '../src/pages/plus/export/[league]/[id]/[file]';
import { onRequest } from '../src/middleware';
import { FLAGS } from '../src/utils/features';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { clearPlusViewerMemo } from '../src/resources/pro';
import { BOX_CSV_COLUMNS, PLAYS_CSV_COLUMNS, boxCsv, playsCsv } from '../src/utils/plus';

vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: (name: string) =>
    ['ADMIN_PASS', 'PRO_COOKIE_SECRET'].includes(name) ? 'synthetic-secret' : undefined }));

const sample = vi.hoisted(() => ({
    header: {}, advBoxScore: { team: [{ team_id: 1, fixture_metric: 3 }] },
    plays: [{ game_play_number: 1, period: 1, text: 'Synthetic rush', clock: { displayValue: '12:00' },
        homeTeamId: 1, awayTeamId: 2, homeTeamAbbrev: 'ONE', awayTeamAbbrev: 'TWO',
        start: { pos_team: { id: 1 }, down: 1, distance: 10, yardsToEndzone: 60 } }],
}));
vi.mock('../src/routes/game', async orig => ({
    ...(await orig<typeof import('../src/routes/game')>()), retrieveProcessedGameAsPage: async () => sample,
}));
vi.mock('../src/utils/sourceOverride', async orig => ({
    ...(await orig<typeof import('../src/utils/sourceOverride')>()), gameSourceRead: async () => ({ source: null, unknown: false }),
}));

const original = { ...FLAGS };
beforeEach(() => {
    vi.stubGlobal('fetch', () => { throw new Error('Unexpected external request'); });
    clearPlusViewerMemo();
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    FLAGS['plus-teasers'] = 'off';
    FLAGS['gop-plus'] = 'preview';
});
afterEach(() => {
    vi.unstubAllGlobals();
    Object.assign(FLAGS, original);
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    clearPlusViewerMemo();
});

async function visit(path: string, cookie: string) {
    const locals: Record<string, unknown> = {};
    const ctx = {
        request: new Request('https://fixture.invalid' + path, { headers: { cookie } }),
        locals, cache: { set: () => {} },
        redirect: (location: string, status = 302) => new Response(null, { status, headers: { location } }),
    };
    let reached = false;
    const response = await onRequest(ctx as unknown as Parameters<typeof onRequest>[0], async (rewrite?: unknown) => {
        reached = !rewrite;
        return new Response('fixture');
    });
    if (!response) throw new Error('Missing middleware response');
    return { response, reached, locals };
}

// Pin free controls separately so expanding a paid list cannot hide a regression.
const free = ['/rankings', '/rankings?view=poll', '/year/2025/players/passing',
    '/nfl/year/2025/ngs/receiving', '/charts/builder'];
const restricted = [
    '/leaders/teams', '/leaders/teams?sort=success_off_rush', '/nfl/leaders/teams?view=programs',
    ...['cfb', 'nfl'].flatMap(league =>
        ['drive-efficiency', 'deserved-wins', 'position-defense', 'turnover-luck', 'situational']
            .map(slug => (league === 'nfl' ? '/nfl' : '') + '/year/2025/teams/' + slug + '/')),
    '/nfl/year/2025/ngs/receiving?week=3', '/rankings?view=movement',
    '/plus/fourth-downs?week=3', '/plus/export/cfb/401000011/plays.csv',
    '/plus/export/nfl/401000012/box.csv', '/plus/export/cfb/team-seasons.csv',
    '/plus/export/nfl/player-seasons.csv',
];

test.each(['guest', 'plus', 'pro'])('football direct links and filters in preview for %s', async tier => {
    const email = tier + '@example.invalid';
    let cookie = PREVIEW_COOKIE + '=' + await mintPreviewCookie('synthetic-secret');
    if (tier !== 'guest') {
        await SESSION.put('pro:ent:' + email, JSON.stringify({ tier, expires: new Date(Date.now() + 86400000).toISOString() }));
        cookie += '; ' + PRO_COOKIE + '=' + await mintProCookie(email, 'synthetic-secret');
    }
    for (const path of free) {
        const result = await visit(path, cookie);
        expect(result.reached, path).toBe(true);
        expect(result.response.status, path).toBe(200);
    }
    for (const path of restricted) {
        const { response, reached, locals } = await visit(path, cookie);
        expect(reached, path).toBe(tier !== 'guest');
        if (tier === 'guest') {
            expect(response.status, path).toBe(302);
            expect(response.headers.get('location'), path).toContain('/pricing#plus');
            expect(response.headers.get('cache-control'), path).toContain('no-store');
        } else {
            expect(response.status, path).toBe(200);
            expect(locals.plus, path).toMatchObject({ email, tier });
        }
    }
    for (const league of ['cfb', 'nfl']) {
        for (const file of ['plays.csv', 'box.csv']) {
            const path = '/plus/export/' + league + '/401000011/' + file;
            const { locals } = await visit(path, cookie);
            const response = await exportGame({
                request: new Request('https://fixture.invalid' + path), locals,
                params: { league, id: '401000011', file },
            } as unknown as Parameters<typeof exportGame>[0]);
            expect(response.status, path).toBe(tier === 'guest' ? 403 : 200);
            expect(response.headers.get('cache-control')).toContain('no-store');
            const csv = await response.text();
            if (tier === 'guest') expect(csv).toBe('Forbidden');
            else {
                expect(response.headers.get('content-type')).toContain('text/csv');
                expect(csv).toContain(file === 'plays.csv' ? 'Synthetic rush' : 'fixture_metric');
            }
        }
    }
    // Memory-only launch simulation without the preview cookie.
    FLAGS['gop-plus'] = 'on';
    const user = cookie.split('; ')[1] ?? '';
    const path = '/year/2024/players/passing';
    expect((await visit(path, user)).reached).toBe(true);
    const filtered = await visit(path + '?conference=SEC', user);
    expect(filtered.reached).toBe(tier !== 'guest');
    if (tier === 'guest') {
        expect(filtered.response.status).toBe(302);
        expect(filtered.response.headers.get('location')).toBe(path);
    }
});

test('public controls stay reachable with either flag setting and teasers expose only partial access', async () => {
    for (const mode of ['off', 'on'] as const) {
        FLAGS['gop-plus'] = mode;
        for (const path of ['/rankings', '/year/2024/players/passing']) {
            expect((await visit(path, '')).reached, path).toBe(true);
        }
    }
    FLAGS['plus-teasers'] = 'on';
    FLAGS['cfb-turnover-luck'] = 'on';
    const teaser = await visit('/year/2025/teams/turnover-luck', '');
    expect(teaser.reached).toBe(true);
    expect(teaser.locals.plusTeaser).toBe(true);
    expect(teaser.locals.plus).toBeFalsy();
});

test('review inventory matches both football serializers, including variable stat names', () => {
    const play = playsCsv(sample as unknown as Parameters<typeof playsCsv>[0], '401000011');
    const box = boxCsv(sample as unknown as Parameters<typeof boxCsv>[0], '401000011');
    const header = (csv: string) => csv.replace(/^\uFEFF/, '').split(/\r?\n/)[0].split(',');
    expect(header(play)).toEqual([...PLAYS_CSV_COLUMNS]);
    expect(header(box)).toEqual([...BOX_CSV_COLUMNS]);
    expect(box).toContain('fixture_metric');
    expect([...PLAYS_CSV_COLUMNS]).toEqual([
        'game_id', 'play_number', 'period', 'clock', 'offense_id', 'offense', 'defense_id', 'defense',
        'down', 'distance', 'yards_to_endzone', 'situation', 'play_type', 'description', 'away_score', 'home_score',
        'scoring_play', 'ep_before', 'ep_after', 'epa', 'offense_wp_before', 'offense_wp_after', 'wpa',
        'fourth_down_recommendation', 'go_wp', 'fg_wp', 'punt_wp',
    ]);
    expect([...BOX_CSV_COLUMNS]).toEqual(['game_id', 'section', 'team_id', 'team', 'player', 'stat', 'value']);
});
