import { expect, test } from 'vitest';
import { policyFor } from '../src/features/flags/lifecycle';
import { stateHistory } from '../scripts/lib/flag-lifecycle.mjs';
import { assessRetirement, retirementPlan } from '../scripts/lib/flag-retirement.mjs';
import { retireAstro } from '../scripts/lib/retire-astro.mjs';

// Reduced from the public game header, pregame and team record branches at 21b59dce1.
const path = 'src/components/game/GameHeader.astro';
const importGate = "import { isFeatureEnabled } from '../../utils/features';";
const gate = "isFeatureEnabled('game-links', Astro.locals)";
const page = (body: string, markup = '') => ['---', importGate, body, '---', markup].join('\r\n');
const header = page('const links = ' + gate + ';', '<GameTitle links={links} /><GameTitle links={links} />');
const sources = new Map([[path, header]]);
const row = { name: 'game-links', state: 'on', owner: 'football', errors: [], kind: 'release', ageDays: 59 };
const report = { rows: [{ ...row, ...assessRetirement(row, sources, false) }], unknown: [], shallow: false };

test('separate release review from migration, operational, experiment and paid checks', () => {
    expect(policyFor('scoreboard-compact').kind).toBe('release');
    expect(policyFor('future-control').kind).toBe('unclassified');
    expect(policyFor('lean-game-css').kind).toBe('migration');
    expect(policyFor('queue-purges').kind).toBe('operational');
    expect(policyFor('season-finder-ai-read').kind).toBe('experiment');
    for (const name of ['gop-plus', 'wnba-current-impact', 'nfl-props', 'cfb-player-war', 'game-finder',
        'player-pass-direction', 'nba-team-cap-sheet', 'team-season-finder', 'stat-search', 'all-time-leaderboards']) expect(policyFor(name).kind).toBe('entitlement');
    expect(report.rows[0].eligible).toBe(true);
    for (const change of [{ state: 'preview' }, { state: 'off' }, { kind: 'operational' },
        { resolverGate: 'plus' }, { resolverGate: 'pro' }, { errors: ['duplicate'] }, { ageDays: null }]) {
        expect(assessRetirement({ ...row, ...change }, sources, false).blockers.length).toBeGreaterThan(0);
    }
    expect(assessRetirement({ ...row, ageDays: 29 }, sources, false)).toMatchObject({ eligible: false, blockers: [] });
    expect(assessRetirement(row, sources, true).eligible).toBe(false);
});

test('put direct checks first without dropping incidental matches or trusting stale claims', () => {
    const extra = 'src/pages/about.astro';
    const list = new Map([[extra, '<p>game-links</p>'], [path, header]]);
    expect(assessRetirement(row, list, false)).toMatchObject({
        consumers: [path, extra], blockers: ['expected a single Astro consumer'], eligible: false,
    });
    for (const change of [{ state: 'preview' }, { kind: 'operational' }, { resolverGate: 'plus' },
        { consumers: [extra] }, { consumers: [path, extra] }]) {
        const rows = [{ ...report.rows[0], ...change }];
        expect(() => retirementPlan({ ...report, rows }, [row.name], () => header)).toThrow('inconsistent retirement audit');
    }
});

test('retain the second guard and the complete default-on markup', () => {
    const guard = page(`const recordRows = ${gate} && bothSides ? resumeRows(events) : [];`);
    expect(retireAstro(path, guard, row.name)).toContain('const recordRows = bothSides ? resumeRows(events) : [];');
    const content = '<div class="container-fluid"><GameEssentials /><RecentForm /></div>';
    const pregame = page('', `<main>{(${gate}) && (${content})}</main>`);
    expect(retireAstro(path, pregame, row.name)).toContain(`<main>${content}</main>`);
});

test('plan prop and declaration edits in memory and stop on any invalid request', () => {
    const state = 'src/features/flags/states/football.ts';
    const heading = '    // ---- public pages ----\r\n';
    const registry = heading + "    // Link the team names\r\n    'game-links': 'on',\r\n    'coaches': 'on',\r\n";
    const policy = 'src/features/flags/lifecycle.ts';
    const release = "const releases: ReadonlySet<string> = new Set<FlagName>(['game-links', 'coaches',]);";
    const read = (key: string) => key === state ? registry : key === policy ? release : header;
    const plan = retirementPlan(report, [row.name], read);
    expect(plan.get(path)?.after).toContain('<GameTitle links={true} /><GameTitle links={true} />');
    expect(plan.get(path)?.after).not.toContain('isFeatureEnabled');
    expect(plan.get(policy)?.after).toBe(release.replace("'game-links', ", ''));
    const formatted = release.replace("'game-links', ", "'game-links',\r\n    ") + '  \r\n// keep trailing spaces   \r\n';
    const edited = retirementPlan(report, [row.name], (file: string) => file === policy ? formatted : read(file));
    expect(edited.get(policy)?.after).toBe(formatted.replace("'game-links',", ''));
    expect(plan.get(state)?.after).toBe(heading + "    'coaches': 'on',\r\n");
    expect(() => retirementPlan(report, [row.name, 'missing'], read)).toThrow('unknown flag');
    expect(() => retirementPlan({ ...report, shallow: true }, [row.name], read)).toThrow('full history');
    expect(() => retirementPlan(report, [row.name], () => header)).toThrow('public declaration');
    expect(() => retirementPlan(report, [], read)).toThrow('explicit flag names');
});

test('reject shadowed imports, unrelated consumers and ambiguous expressions', () => {
    for (const source of [
        header.replace('utils/features', 'utils/other'),
        page(`function nested(isFeatureEnabled) { return ${gate} && bothSides ? rows : []; }`),
        header + '<a href="?flags=game-links:off">old view</a>',
        header + '{isFeatureEnabled(`game-links`, Astro.locals)}',
        header.replace('Astro.locals', 'getLocals()'),
        header.replace('links={links}', 'links={!links}'),
        header.replace(gate, gate + ' || other'),
        header.replace(gate, '!' + gate),
    ]) expect(() => retireAstro(path, source, row.name)).toThrow();
    const mixed = new Map(sources);
    mixed.set('src/utils/cacheKey.ts', "const key = 'game-links';");
    const blocked = assessRetirement(row, mixed, false);
    expect(blocked.eligible).toBe(false);
    expect(blocked.consumers).toContain('src/utils/cacheKey.ts');
    expect(blocked.consumers).toContain(path);
});

test('a same-commit move preserves age but a reintroduced name starts a new observation period', () => {
    const added = "+    'game-links': 'on',";
    const deleted = "-    'game-links': 'on',";
    const log = ['@2026-10-29 a', added, '@2026-11-01 b', added, deleted];
    expect(stateHistory(log.join('\n')).last.get('game-links')?.date).toBe('2026-10-29');
    log.push('@2026-11-03 c', deleted);
    expect(stateHistory(log.join('\n')).removed.get('game-links')).toMatchObject({ retired: '2026-11-03', sha: 'c' });
    log.push('@2026-12-23 d', added);
    const current = stateHistory(log.join('\n'));
    expect(current.last.get('game-links')?.date).toBe('2026-12-23');
    expect(current.removed.size).toBe(0);
});

test('retain cooked TypeScript flag names and inconclusive parses in the manual queue', () => {
    const extra = 'src/utils/other.ts';
    const check = (code: string) => assessRetirement(row, new Map([...sources, [extra, code]]), false);
    for (const code of [
        "isFeatureEnabled('game\\x2dlinks')",
        'const hint = `game\\u002dlinks ${user}`',
        '/* game-links */ const broken = ;',
    ]) {
        expect(check(code)).toMatchObject({ eligible: false, consumers: [path, extra] });
    }
    expect(check('// example game-links')).toMatchObject({ eligible: true });
});

test('reject duplicate candidates and invalid ages even with a stale empty blocker list', () => {
    const read = () => { throw new Error('unexpected file read'); };
    const candidate = report.rows[0];
    const plan = (rows: typeof report.rows) => retirementPlan({ ...report, rows }, [row.name], read);
    expect(() => plan([candidate, candidate])).toThrow('duplicate retirement');
    for (const ageDays of [NaN, Infinity, -1]) {
        expect(assessRetirement({ ...row, ageDays }, sources, false).eligible).toBe(false);
        expect(() => plan([{ ...candidate, ageDays }])).toThrow('inconsistent');
    }
});

test.each(['.astro', '.svelte', '.ts'])('escaped guards in %s require review without blocking unrelated escapes', ext => {
    const check = (name: string) => assessRetirement(row,
        new Map([...sources, ['src/pages/example' + ext, "isFeatureEnabled('" + name + "')"]]), false);
    for (const name of ['game\\x2dlinks', 'game\\u002dlinks', 'game\\u{2d}links', 'game\\-links']) {
        expect(check(name).eligible).toBe(false);
    }
    expect(check('other\\x2dlinks').eligible).toBe(true);
});
