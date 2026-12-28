import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { expect, test } from 'vitest';
import { markdown, planCatalog } from '../scripts/lib/plan-catalog';
import { audiences, inspect, samples, surfaces } from '../src/admin/accessPolicy';
import PlayerValue from '../src/components/player/PlayerValue.astro';
import type { CfbPlayerWarRow } from '../src/resources/playerWar';
import { BASKETBALL_LEAGUES } from '../src/utils/league';
import { PLUS_EXPORT_LEAGUES } from '../src/utils/plus';
import { renderLocals } from './helpers/renderLocals';

const report = planCatalog();

test('headline review keeps guest samples separate from the modeled full plan', () => {
    expect(report.headlineReview).toHaveLength(16);
    expect(report.headlineReview).toContainEqual({ scope: 'cfb', name: 'Form', guest: 'Teaser', full: 'Plus', target: 'Free snapshot' });
    expect(report.headlineReview).toContainEqual({ scope: 'nba', name: 'Player WAR', guest: 'Plus', full: 'Plus', target: 'Free headline' });
});
const find = (scope: string, name: string) => {
    const matches = report.rows.filter(row => row.scope === scope && row.name === name);
    expect(matches, scope + ' ' + name).toHaveLength(1);
    return matches[0];
};

test('every fixed access example retains each surface and tier without exporting viewer data', () => {
    for (const sample of samples) {
        const row = report.rows.find(r => r.path === sample.path && r.kind !== 'panel')!;
        for (const surface of surfaces) {
            expect(row[surface].tiers, sample.path).toEqual(audiences.map(tier => ({
                tier, access: inspect(sample, { surface, tier, addons: [] }).access,
            })));
        }
    }
    expect(JSON.stringify(report)).not.toMatch(/@|flagOverrides|adminAuthed|expires|locals/);
    expect(find('pro', 'Portal board').launch.exceptions).toContain('analyst + portal');
    expect(find('pro', 'Teams').launch.label).toBe('pro, program');
});

test('the access review distinguishes gated panels from open pages and flags copy omissions', () => {
    expect(find('cfb', 'College player (QB)').launch.label).toBe('Free');
    expect(find('cfb', 'Player WAR').launch.label).toBe('Plus');
    expect(find('nfl', 'Player WAR').launch.label).toBe('Free');
    for (const league of ['cfb', 'nfl']) {
        expect(find(league, 'Passing direction').launch.label).toBe('Plus');
        expect(find(league, 'Season finder export').flags).toContain('stat-search');
        expect(find(league, 'Team season finder export').launch.label).toBe('Plus');
        expect(find(league, 'Form').launch.tiers[0].access).toBe('Teaser');
    }
    for (const league of BASKETBALL_LEAGUES) {
        expect(find(league, 'Recent form').launch.label).toBe('Free');
        expect(find(league, 'Player BPM').launch.label).toBe('Free');
        expect(find(league, 'Player impact beyond BPM').launch.label).toBe('Plus');
        expect(find(league, 'Player WAR').launch.label).toBe('Plus');
        expect(find(league, 'WAR and value board').launch.label).toBe('Plus');
        if (league === 'mbb' || league === 'wbb') {
            expect(find(league, 'College impact board (RAPM)').launch.label).toBe('Plus');
        } else {
            expect(find(league, 'Impact board (BPM headline)').launch.label).toBe('Free');
            expect(find(league, 'Impact board beyond BPM').launch.label).toBe('Plus');
            expect(find(league, 'Three similar players').launch.label).toBe('Free');
            expect(find(league, 'Similar players across seasons and ages').launch.label).toBe('Plus');
        }
    }
    expect(find('nba', 'Team cap sheet').launch.tiers[0].access).toBe('Teaser');
    expect(report.review).toEqual(expect.arrayContaining(['nba-team-cap-sheet', 'player-pass-direction', 'bball-season-search', 'bball-similar-players']));
    expect(report.review).not.toContain('bball-war');
    const included = (scope: string) => report.descriptions.find(d => d.scope === scope)!.names;
    expect(included('nfl')).not.toContain('Player WAR');
    expect(included('cfb')).toContain('Player WAR');
    expect(included('nba')).toContain('Team cap sheet');
    expect(included('wnba')).not.toContain('Team cap sheet');
    const preview = markdown(report);
    expect(preview).toContain('Missing sheets can return 404');
    expect(preview).toContain('Guest teaser');
});

test.each(['cfb', 'nfl'])('%s season metric choices keep the free view separate from paid depth', league => {
    const base = find(league, 'One-season teams');
    for (const [key, label] of [['havoc_off', 'Free'], ['line_yards_off_rush', 'Plus']]) {
        const rows = report.rows.filter(row => row.path === base.path + '&sort=' + key);
        expect(rows).toHaveLength(1);
        const [row] = rows;
        expect(row.scope).toBe(league);
        expect(row.flags).toEqual(base.flags);
        expect(row.public.label).toBe('Off');
        expect(row.preview.label).toBe(label);
        expect(row.launch.label).toBe(label);
        expect(report.descriptions.find(d => d.scope === league)!.names.includes(row.name)).toBe(label === 'Plus');
    }
});

test('the six league plans include recurring tools, with league-specific alert and use limits', () => {
    for (const scope of PLUS_EXPORT_LEAGUES) {
        for (const name of ['Game finder', 'Season search', 'Personal box score CSV', 'Personal play-by-play CSV', 'My teams sync', 'Follow alerts']) {
            expect(find(scope, name).launch.label).toBe('Plus');
        }
    }
    expect(find('cfb', 'Follow alerts').note).not.toContain('Injury');
    expect(find('nba', 'Follow alerts').note).toContain('Injury');
    expect(find('wbb', 'Follow alerts').note).not.toContain('team /');
});

test('the catalog matches rendered college WAR for a real season and never sells a failed read', async () => {
    const container = await AstroContainer.create();
    const reportRow = find('cfb', 'Player WAR');
    const sample = samples.find(s => s.path === reportRow.path)!;
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/cfb-player-war.json', import.meta.url), 'utf8'));
    const player = (fixture.data as CfbPlayerWarRow[]).find(p => '/players/' + p.player_id + '?season=' + p.season === sample.path)!;
    for (const surface of ['preview', 'launch'] as const) {
        for (const { tier, access } of reportRow[surface].tiers) {
            const { locals } = inspect(sample, { surface, tier, addons: [] });
            const render = (rows: CfbPlayerWarRow[] | null) => container.renderToString(PlayerValue, {
                props: { rows, season: player.season, name: player.player_name! },
                request: new Request('https://gameonpaper.com' + sample.path),
                locals: renderLocals({ ...locals, league: 'cfb' }),
            });
            const html = await render([player]);
            expect(html.includes('id="player-value-table"')).toBe(access === 'Open');
            expect(html.includes('id="player-value-plus"')).toBe(access === 'Plus');
            if (access === 'Plus') expect(await render(null)).not.toContain('id="player-value-plus"');
        }
    }
}, 30_000);
