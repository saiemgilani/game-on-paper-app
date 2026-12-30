import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  classifyTarget, clientIp, createCollector, gopStorage, sendToIngest,
  featureEvent, FEATURE_EVENTS, isJobRequest, SERVER_FEATURE_EVENTS, timedFetch, validateClientEvent,
} from '../src/utils/telemetry';

afterEach(() => vi.unstubAllGlobals());

describe('classifyTarget', () => {
  test('maps known upstreams', () => {
    const py = 'http://python:7000', sm = 'http://summary:3000';
    expect(classifyTarget('https://cdn.espn.com/core/college-football/playbyplay?gameId=1', py, sm)).toBe('espn_pbp');
    expect(classifyTarget('https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard', py, sm)).toBe('espn_scoreboard');
    expect(classifyTarget('https://site.api.espn.com/apis/site/v2/sports/football/college-football/teams', py, sm)).toBe('espn_schedule');
    expect(classifyTarget('https://sports.core.api.espn.com/v2/sports/football/leagues/college-football/seasons/2024/teams/52/record?lang=en&region=us', py, sm)).toBe('espn_team');
    expect(classifyTarget('https://site.api.espn.com/apis/site/v2/sports/football/college-football/teams/52/schedule?season=2024', py, sm)).toBe('espn_team_schedule');
    expect(classifyTarget('http://python:7000/cfb/process', py, sm)).toBe('flask_process');
    expect(classifyTarget('http://summary:3000/', py, sm)).toBe('summary');
    expect(classifyTarget('https://collegefootballdata.com', py, sm)).toBe('other');
    const relayed = `https://api.gameonpaper.com/espn/proxy?url=${encodeURIComponent('https://cdn.espn.com/core/college-football/playbyplay?xhr=1&gameId=401')}`;
    expect(classifyTarget(relayed, py, sm)).toBe('espn_relay');
  });
});

describe('timedFetch', () => {
  test('records ok upstream event into the ALS collector', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const c = createCollector();
    await gopStorage.run(c, () =>
      timedFetch('http://python:7000/cfb/process', { method: 'POST' },
        { game_id: '401', pythonBase: 'http://python:7000' }));
    expect(c.events).toHaveLength(1);
    const row = c.events[0].row as any;
    expect(c.events[0].table).toBe('upstream_log');
    expect(row.target).toBe('flask_process');
    expect(row.ok).toBe(true);
    expect(row.game_id).toBe('401');
  });
  test('records failure event and rethrows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    const c = createCollector();
    await expect(gopStorage.run(c, () => timedFetch('https://cdn.espn.com/core/college-football/playbyplay?gameId=9'))).rejects.toThrow();
    const row = c.events[0].row as any;
    expect(row.ok).toBe(false);
    expect(row.error).toContain('ECONNREFUSED');
    expect(row.game_id).toBe('9');
  });
  test('is a plain fetch when no collector is active', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x')));
    const resp = await timedFetch('https://example.com');
    expect(resp.status).toBe(200);
  });
});

describe('sendToIngest', () => {
  test('never rejects on network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    await expect(sendToIngest([{ table: 'error_log', row: {} }], { url: 'http://x/gop/ingest', key: 'k' }))
      .resolves.toBeUndefined();
  });
  test('no-ops without events or key', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    await sendToIngest([], { url: 'http://x', key: 'k' });
    await sendToIngest([{ table: 'error_log', row: {} }], { url: 'http://x', key: '' });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('validateClientEvent', () => {
  test('js_error -> error_log row', () => {
    const e = validateClientEvent({ type: 'js_error', name: 'boom', value: 'stack', path: '/cfb/', game_id: '4' }, 'UA', '1.2.3.4')!;
    expect(e.table).toBe('error_log');
    expect((e.row as any).service).toBe('client');
  });
  test('web_vital -> client_event row; junk -> null', () => {
    const e = validateClientEvent({ type: 'web_vital', name: 'LCP', value: 2100, path: '/' }, 'UA', null)!;
    expect(e.table).toBe('client_event');
    expect((e.row as any).value).toBe(2100);
    expect(validateClientEvent({ type: 'nonsense' }, 'UA', null)).toBeNull();
  });
  test('do not invent perfect page visits from missing or malformed measurements', () => {
    const record = (name: unknown, value: unknown) => validateClientEvent({ type: 'web_vital', name, value }, 'UA', null);
    for (const name of ['LCP', 'CLS', 'INP']) {
      for (const value of [null, false, [], {}, '0', NaN, Infinity, -1]) expect(record(name, value)).toBeNull();
      expect(record(name, 0.01)?.row.value).toBe(0.01);
    }
    expect(record('LCP', 0)).toBeNull();
    expect(record('CLS', 0)?.row.value).toBe(0);
    expect(record('INP', 0)?.row.value).toBe(0);
    for (const name of ['Other', ['CLS'], null]) expect(record(name, 1)).toBeNull();
  });
  test('keep only local pathnames and intact game identifiers', () => {
    const event = (path: unknown, game_id: unknown) =>
      validateClientEvent({ type: 'web_vital', name: 'CLS', value: 0, path, game_id }, 'UA', null)?.row;
    expect(event('/game/401729745?param=value#details', '401729745')).toMatchObject({ path: '/game/401729745', game_id: '401729745' });
    for (const path of ['//host/path', 'https://host/path', '/\\host/path', '/\npath', {}]) {
      expect(event(path, ['1'])).toMatchObject({ path: '', game_id: null });
    }
    expect(event('/', '1'.repeat(21))?.game_id).toBeNull();
  });
  test('a feature event: the plan in the type, a known name, and nothing about who', () => {
    const e = validateClientEvent({ type: 'feature', name: 'Plus Export', value: 'x', path: '/game/401', game_id: '401' }, 'UA', '1.2.3.4', 'plus')!;
    expect(e).toEqual({ table: 'client_event', row: { type: 'feature:plus', tier: 'plus', name: 'Plus Export', value: null, path: '/game/401', game_id: '401', ua: null, ip: null } });
    expect(validateClientEvent({ type: 'feature', name: 'Share Card', path: '/plus' }, 'UA', '1.2.3.4')!.row.type).toBe('feature:free');
    // the server's own two are not the browser's to send
    for (const name of SERVER_FEATURE_EVENTS) expect(validateClientEvent({ type: 'feature', name, path: '/' }, 'UA', null, 'plus')).toBeNull();
    expect(validateClientEvent({ type: 'feature', name: 'Made Up', path: '/' }, 'UA', null, 'plus')).toBeNull();
    expect(validateClientEvent({ type: 'feature', name: ['Share Card'], path: '/' }, 'UA', null)).toBeNull();
  });
  test('every name the site sends is a known feature event, and every known one has a sender', () => {
    // track('<name>' in the browser (utils/track.ts), featureEvent('<name>' on the server
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(astro|svelte|ts)$/.test(f)).map((f) => readFileSync(join(src, f), 'utf8'));
    const sentBy = (fn: string) => [...new Set(files.flatMap((text) => [...text.matchAll(new RegExp(`\\b${fn}\\('([^']+)'`, 'g'))].map((m) => m[1])))].sort();
    expect(sentBy('featureEvent')).toEqual([...SERVER_FEATURE_EVENTS].sort());
    expect(sentBy('track')).toEqual(FEATURE_EVENTS.filter((n) => !SERVER_FEATURE_EVENTS.includes(n)).sort());
  });
  test('featureEvent rides the request\'s collector, skips the evidence job, and is dropped outside a request', () => {
    const c = createCollector();
    gopStorage.run(c, () => {
      featureEvent('Sign In', 'plus', '/pro/auth', new Headers({ cookie: 'a=1; gop_pro=x', 'user-agent': 'Mozilla/5.0 Chrome/131' }));
      featureEvent('Sign In', undefined, '/pro/auth', new Headers());
      featureEvent('Flag Preview Opened', 'pro', '/preview/plus', new Headers({ cookie: 'gop_preview=y; gop_evidence=z' }));
      featureEvent('Flag Preview Opened', 'pro', '/preview/plus', new Headers({ 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' }));
    });
    expect(c.events.map((e) => [e.row.type, e.row.tier, e.row.name, e.row.path, e.row.ip, e.row.ua])).toEqual([
      ['feature:plus', 'plus', 'Sign In', '/pro/auth', null, null], ['feature:free', 'free', 'Sign In', '/pro/auth', null, null],
    ]);
    expect(() => featureEvent('Sign In', 'plus', '/pro/auth', new Headers())).not.toThrow();
    expect(isJobRequest('not_gop_evidence=1', 'Mozilla/5.0 (iPhone) Safari/604.1')).toBe(false);
  });
});

describe('clientIp', () => {
  test('prefers cf-connecting-ip, then x-real-ip, then fallback', () => {
    expect(clientIp(new Headers({ 'cf-connecting-ip': '1.1.1.1', 'x-real-ip': '2.2.2.2' }))).toBe('1.1.1.1');
    expect(clientIp(new Headers({ 'x-real-ip': '2.2.2.2' }))).toBe('2.2.2.2');
    expect(clientIp(new Headers(), '3.3.3.3')).toBe('3.3.3.3');
    expect(clientIp(new Headers())).toBeNull();
  });
  test('rejects malformed proxy-header values and falls through', () => {
    expect(clientIp(new Headers({ 'cf-connecting-ip': 'nonsense injection' }))).toBeNull();
    expect(clientIp(new Headers({ 'cf-connecting-ip': 'junk value', 'x-real-ip': '2.2.2.2' }))).toBe('2.2.2.2');
    expect(clientIp(new Headers({ 'cf-connecting-ip': '2001:db8::1' }))).toBe('2001:db8::1');
  });
});

describe('classifyTarget: sdv data api', () => {
  test('labels the SDV API rather than lumping it into other', () => {
    expect(classifyTarget('https://data.sportsdataverse.org/v1/cfb/team_season?year=2025'))
      .toBe('sdv_api');
  });
  test('still falls back to other for genuinely unknown hosts', () => {
    expect(classifyTarget('https://example.com/thing')).toBe('other');
  });
});

describe('callerHeaders', () => {
    test('forwards the visitor of the current request, and nothing outside one', async () => {
        const { callerHeaders, createCollector, gopStorage } = await import('../src/utils/telemetry');
        expect(callerHeaders()).toEqual({});
        const c = createCollector();
        c.client = { ip: '67.183.195.118', ua: 'crawler/1', page: '/game/401' };
        expect(gopStorage.run(c, () => callerHeaders())).toEqual({
            'X-GOP-Client-IP': '67.183.195.118', 'X-GOP-Client-UA': 'crawler/1', 'X-GOP-Page': '/game/401',
        });
        c.client = { ip: null, ua: '', page: '/' };
        expect(gopStorage.run(c, () => callerHeaders())).toEqual({ 'X-GOP-Client-UA': '', 'X-GOP-Page': '/' });
    });
});

test('a relay row keeps the relayed game id', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  const c = createCollector();
  const url = `https://api.gameonpaper.com/espn/proxy?url=${encodeURIComponent('https://cdn.espn.com/core/college-football/playbyplay?xhr=1&gameId=401')}`;
  await gopStorage.run(c, () => timedFetch(url));
  expect(c.events[0].row).toMatchObject({ target: 'espn_relay', game_id: '401' });
});

test('ingest sends every event, in batches the server reads whole', async () => {
  const posted: number[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => {
    posted.push(JSON.parse(String(init?.body)).events.length);
    return new Response('{}');
  }));
  const events = Array.from({ length: 450 }, (_, i) => ({ table: 'upstream_log', row: { i } })) as any;
  await sendToIngest(events, { url: 'http://python:7000/gop/ingest', key: 'k' });
  expect(posted).toEqual([200, 200, 50]);
});
