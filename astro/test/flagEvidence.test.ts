import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { NCAA_FOOTBALL } from '../src/resources/highSchools';
import { BASKETBALL } from '../src/basketball/config';
import { flagGroups, flagStatePath } from '../src/features/flags/registry';
import { FLAGS } from '../src/utils/features';
import { FLAG_EVIDENCE, UNKNOWN } from '../src/utils/flagEvidence';
import { LEAGUES, type League } from '../src/utils/league';

// The evidence manifest (utils/flagEvidence.ts) must name every 'preview' flag and nothing else: a new preview flag
// without an entry, an entry for a flag that is gone, or an entry left behind after promotion all fail here.

const preview = Object.keys(FLAGS).filter((f) => FLAGS[f] === 'preview');
const entries = Object.keys(FLAG_EVIDENCE);

const SCHEMAS = new Set([
    ...Object.values(LEAGUES).map((l) => l.sdvSchema),
    ...Object.values(BASKETBALL).map((b) => b.gamesSource.schema),
    NCAA_FOOTBALL.schema,
]);

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => !/(?:flagEvidence\.ts$|features[\\/]flags[\\/]evidence[\\/])/.test(f));
const read = (re: RegExp) => files.filter((f) => re.test(f)).map((f) => readFileSync(join(SRC, f), 'utf8')).join('\n');
const markup = read(/\.(astro|svelte)$/);
// every table a read names is a quoted literal in the code (catches a typo or a stale table, not a wrong league)
const code = read(/\.(ts|astro|svelte)$/);

describe('flag evidence manifest', () => {
    test('the prediction tracker checks both college schedules where it grades finals', () => {
        const tracker = FLAG_EVIDENCE['prediction-tracker'];
        expect(tracker.routes).toEqual(expect.arrayContaining(['/mbb/predictions', '/wbb/predictions']));
        expect(tracker.reads.filter(r => r.endsWith('/schedule')).sort()).toEqual(['mbb/schedule', 'wbb/schedule']);
        const log = FLAG_EVIDENCE['bball-prediction-log'];
        if (!log) return; // public: its entry is gone, and nothing below is about it
        expect(log.requires).toContain('prediction-tracker');
        expect(log.routes).toContain('/nba/predictions');
        expect(tracker.routes).not.toContain('/nba/predictions');
    });

    test('the NBA sort probe reads careers from the same stats schema as the coach board', () => {
        const careers = FLAG_EVIDENCE['coach-sort-dir'].reads.filter(r => r.endsWith('/coach_careers'));
        expect(careers).toEqual(['nfl/coach_careers', LEAGUES.nba.sdvSchema + '/coach_careers']);
    });

    test('every preview flag has an entry', () => {
        expect(preview.filter((f) => !FLAG_EVIDENCE[f])).toEqual([]);
    });

    test('no entry names a flag that does not exist', () => {
        expect(entries.filter((f) => !(f in FLAGS))).toEqual([]);
    });

    test('no entry names a flag that is already on (or off)', () => {
        expect(entries.filter((f) => f in FLAGS && FLAGS[f] !== 'preview')).toEqual([]);
    });

    test.each(entries)('%s: routes, reads and links are well formed', (flag) => {
        const e = FLAG_EVIDENCE[flag];
        expect(e.leagues.length).toBeGreaterThan(0);
        expect(e.routes.length).toBeGreaterThan(0);
        expect(e.routes.length).toBeLessThanOrEqual(4);
        for (const [route, selector] of Object.entries(e.selectors ?? {})) {
            expect(e.routes).toContain(route);
            expect(selector.trim()).not.toBe('');
        }
        for (const r of e.routes) {
            expect(r).toMatch(/^\/[^\s]*$/);
            // a sample page belongs to one of the entry's leagues (an unprefixed path is cfb's, or a site page)
            const lg = r.match(/^\/(nfl|nba|wnba|mbb|wbb)(?=[/?#]|$)/)?.[1] ?? 'cfb';
            expect(e.leagues.includes(lg as League) || (lg === 'cfb' && e.leagues.includes('site')), `${flag}: ${r} is not one of ${e.leagues}`).toBe(true);
        }
        for (const r of e.reads) {
            if (r === UNKNOWN) { expect(e.todo, `${flag} reads ${UNKNOWN} without a todo`).toBeTruthy(); continue; }
            const [path, query, ...extra] = r.split('?');
            const [schema, table, ...rest] = path.split('/');
            expect(rest, r).toEqual([]);
            expect(extra, r).toEqual([]);
            // an endpoint's own query (game_finder): plain key=value pairs that order newest first; the job adds limit=1
            if (query !== undefined) {
                expect(query, r).toMatch(/^[a-z_]+=([a-z0-9_-]+|\{season\})(&[a-z_]+=([a-z0-9_-]+|\{season\}))*$/);
                // the grade reads the first row's season: newest first, or one season only (the pbp probe, which an
                // unbounded order=-season times out on)
                expect(query, `${r}: a probe orders newest first or bounds the season`).toMatch(/(^|&)(order=-|season={season}(&|$))/);
                expect(query, `${r}: the job adds limit=1`).not.toMatch(/(^|&)limit=/);
            }
            expect(SCHEMAS.has(schema), `${r}: no Data API schema ${schema}`).toBe(true);
            expect(table, r).toMatch(/^[a-z][a-z0-9_]*$/);
            expect(new RegExp(`['"\`/]${table}['"\`?]`).test(code), `${r}: no code names the table ${table}`).toBe(true);
        }
        expect(new Set(e.reads).size, `${flag} lists a read twice`).toBe(e.reads.length);
        // no Data API read: say where the data comes from instead
        if (e.reads.length === 0) expect(e.sources?.length, `${flag}: no reads and no sources`).toBeGreaterThan(0);
        for (const r of e.requires ?? []) expect(r in FLAGS, `${flag} requires unknown flag ${r}`).toBe(true);
        expect(e.prs.length).toBeGreaterThan(0);
    });

    test('portal freshness evidence requests only the season', () => {
        const [read] = FLAG_EVIDENCE['cfb-portal-unlisted'].reads;
        expect(read).toBe('cfb/portal_entries?source=247&in_latest=true&select=season&order=-season');
    });

    test('pro-only reads are listed for the pro leagues only', () => {
        // resources/gameInfo.ts reads espn_injuries for a pro final; routes/basketball/team.ts reads player_bio to name a
        // pro with no season row. mbb/wbb have neither table, so listing them failed both cards on a read no page makes.
        // the table path, without any probe query
        const college = (flag: string) => (FLAG_EVIDENCE[flag]?.reads ?? []).map((r) => r.split('?')[0]).filter((r) => /^(mbb|wbb)\//.test(r));
        expect(college('bball-game-info').filter((r) => r.endsWith('/espn_injuries'))).toEqual([]);
        expect(college('bball-on-off').filter((r) => r.endsWith('/player_bio'))).toEqual([]);
        // a promoted flag has no entry left to check
        if (FLAG_EVIDENCE['bball-game-info']) expect(FLAG_EVIDENCE['bball-game-info'].reads).toEqual(expect.arrayContaining(['nba/espn_injuries', 'wnba/espn_injuries']));
        expect(FLAG_EVIDENCE['bball-on-off'].reads).toEqual(expect.arrayContaining(['nba_stats/player_bio', 'wnba_stats/player_bio']));
    });

    test.each(entries.filter((f) => FLAG_EVIDENCE[f].selector === undefined))('%s: the source carries its data-flag root', (flag) => {
        // the league namespaces tag their landing with data-flag={league}; a conditional root names it in an expression
        const league = flag in LEAGUES;
        const inExpression = new RegExp(`data-flag=\\{[^}\\n]*'${flag}'`).test(markup);
        expect(markup.includes(`data-flag="${flag}"`) || inExpression || (league && markup.includes('data-flag={league}'))).toBe(true);
    });
});

test('the flag audit and admin links use the same owner for every flag', () => {
    const names: string[] = [];
    for (const [owner, group] of Object.entries(flagGroups)) {
        for (const key of Object.keys(group)) {
            names.push(key);
            expect(flagStatePath(key)).toBe(`astro/src/features/flags/states/${owner}.ts`);
        }
    }
    expect(names.sort()).toEqual(Object.keys(FLAGS).sort());
});
