import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { FLAGS } from '../src/features/flags/registry';
import { BASKETBALL_NAV } from '../src/basketball/config';
import { LEAGUES, type League } from '../src/utils/league';
import { currentTab, isPlusTab, MAX_HUBS, PAGES_PATH, shortcuts, siteMenu } from '../src/utils/siteMenu';
import { plusMark } from '../src/utils/plus';

// The regrouped menu's own rules (utils/siteMenu.ts), league by league.
const leagues = Object.keys(LEAGUES) as League[];
const all = (league: League, listed: (f: string) => boolean = () => true) => siteMenu(league, { listed, cupWindow: true });
const tabs = (league: League) => all(league).flatMap((s) => s.hubs).flatMap((h) => h.tabs);
const at = (path: string) => path.split(/[?#]/)[0].replace(/^\/year\/\d+/, '/year/[year]');
const src = join(import.meta.dirname, '../src/pages');

/** Whether a page file answers a path, `[param]` folders included. */
function answers(dir: string, parts: string[]): boolean {
    if (!existsSync(dir)) return false;
    const names = readdirSync(dir);
    if (!parts.length) return names.some((n) => n === 'index.astro' || /^\[\.\.\..+\]\.astro$/.test(n));
    const [head, ...rest] = parts;
    const fits = (n: string) => n === head || /^\[.+\]$/.test(n);
    return (!rest.length && names.some((n) => n.endsWith('.astro') && fits(n.slice(0, -6)))) || names.some((n) => fits(n) && !n.endsWith('.astro') && answers(join(dir, n), rest));
}

describe.each(leagues)('%s', (league) => {
    test('at most MAX_HUBS lines a section, each label once', () => {
        for (const s of all(league)) expect(s.hubs.length, s.label).toBeLessThanOrEqual(MAX_HUBS);
        const labels = all(league).flatMap((s) => s.hubs).map((h) => h.label);
        expect(labels).toHaveLength(new Set(labels).size);
    });

    test('every page is in one place, exists, and names real flags', () => {
        const paths = tabs(league).map((t) => t.path);
        expect(paths).toHaveLength(new Set(paths).size);
        const shared = ['/glossary', '/data-sources', '/changelog']; // the site's own copies: utils/sitePages.ts
        const missing = paths.map(at).filter((p) => !shared.includes(p) && !answers(join(src, LEAGUES[league].urlPrefix), p.split('/').filter(Boolean)));
        expect(missing).toEqual([]);
        for (const t of tabs(league)) for (const f of t.flags ?? []) expect(Object.hasOwn(FLAGS, f), f).toBe(true);
    });

    test('a hub\'s free pages come before its Plus ones once Plus sells', () => {
        const locals = { preview: true, flagOverrides: { 'gop-plus': true } };
        for (const h of all(league).flatMap((s) => s.hubs)) {
            const paid = h.tabs.map((t) => plusMark(LEAGUES[league].urlPrefix + t.path, locals) !== '' || isPlusTab(t));
            expect(paid, `${h.label}: ${h.tabs.map((t) => t.label).join(', ')}`).toEqual(paid.toSorted((a, b) => Number(a) - Number(b)));
        }
    });

    test('each tab is found from its own URL, any season', () => {
        const menu = all(league);
        for (const t of tabs(league).filter((x) => !x.path.includes('#'))) {
            const [path, query] = t.path.replace(/^\/year\/\d+/, '/year/2019').split('?');
            expect(currentTab(menu, path, new URLSearchParams(query))?.tab.path, t.path).toBe(t.path);
        }
        expect(currentTab(menu, '/nowhere', new URLSearchParams())).toBeNull();
    });

    test('the shortcut row: four to seven links in any month, All pages last', () => {
        for (let month = 1; month <= 12; month++) {
            const row = shortcuts(league, all(league), month);
            expect(row.length, String(month)).toBeGreaterThanOrEqual(4);
            expect(row.length).toBeLessThanOrEqual(7);
            expect(row.at(-1)?.path).toBe(PAGES_PATH);
            for (const t of row) expect(plusMark(LEAGUES[league].urlPrefix + t.path, { preview: true, flagOverrides: { 'gop-plus': true } }), t.label).toBe('');
            const plus = new Set(tabs(league).filter(isPlusTab).map((t) => t.path));
            expect(row.filter((t) => plus.has(t.path))).toEqual([]);
        }
        expect(shortcuts(league, [], 1).map((s) => s.label)).toEqual(['All pages']);
    });

    // the basketball leagues are in preview themselves
    test.skipIf(LEAGUES[league].sport === 'basketball')('with today\'s public flags every section still has a page', () => {
        const now = all(league, (f) => FLAGS[f] === 'on');
        expect(now.map((s) => s.label)).toEqual(expect.arrayContaining(['Scores', 'Teams', 'Players', 'Season', 'Tools']));
    });
});

test('nothing in today\'s menus is lost', () => {
    const header = readFileSync(join(import.meta.dirname, '../src/components/Header.astro'), 'utf8');
    const football = new Set([...tabs('cfb'), ...tabs('nfl')].map((t) => at(t.path)));
    const linked = [...header.matchAll(/(?:lp|carryAdminParams)\((?:lp\()?["'`](\/[^"'`?#]*)/g)].map((m) => at(m[1].replace(/^\/nfl(?=\/)/, '').replace('${METRIC_YEAR}', '2025').replace('${yr}', '2025')));
    expect(linked.length).toBeGreaterThan(40);
    // the season index (/year/N/teams) is listed year by year on /pages
    expect([...new Set(linked)].filter((p) => !football.has(p) && p !== '/year/[year]/teams' && p !== '/scoreboard')).toEqual([]);
    for (const league of ['nba', 'wnba', 'mbb', 'wbb'] as const) {
        const have = new Set(tabs(league).map((t) => t.path));
        const items = Object.values(BASKETBALL_NAV).flatMap((m) => m.sections).flatMap((s) => s.items).filter((i) => !i.leagues || i.leagues.includes(league));
        expect(items.map((i) => i.path).filter((p) => !have.has(p)), league).toEqual([]);
    }
});
