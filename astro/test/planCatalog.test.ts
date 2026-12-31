import './helpers/basketballPreview';
import { replayGuestScoring } from '../scripts/lib/guest-scoring';
import { gunzipSync } from 'node:zlib';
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

test('pricing review includes every actually open guest example at risk and no preview-only claims', () => {
    const guest = (s: typeof report.rows[number]['public']) => s.tiers.find(t => t.tier === 'guest')!.access;
    const affected = report.rows.filter(r => guest(r.public) === 'Open' && guest(r.launch) !== 'Open');
    expect(report.guestChanges.map(r => r.path)).toEqual(affected.map(r => r.path));
    expect(markdown(report)).toContain('Full guest access at risk');
    for (const [i, row] of affected.entries()) {
        const { action, alternative } = report.guestChanges[i];
        expect(action).toContain(guest(row.launch) === 'Teaser' ? 'first 5 rows' : 'open to guests');
        expect(alternative).toBe((row.scope === 'nfl' ? '/nfl' : '') + '/year/2025/' + (row.path.includes('/teams/') ? 'teams' : 'players/passing'));
        expect(markdown(report)).toContain(action);
        expect(report.guestChanges[i]).toMatchObject({ guest: guest(row.launch), full: row.launch.label, kind: row.kind });
    }
});

test('guest loss counts use ranked teams, never per-position rows or truncated career samples', () => {
    const complete = report.guestChanges.filter(row => row.exampleRows);
    expect(complete).toHaveLength(3);
    for (const row of complete) {
        expect(row.exampleRows).toEqual({ season: 2025, full: 136, shown: 5, hidden: 131 });
    }
    expect(report.guestChanges.filter(row => row.guest === 'Teaser' && !row.exampleRows)
        .map(row => row.name)).toEqual(['All-time receiving · TEPA', 'All-time passing', 'Coach careers', 'Coaches of a past season', 'All-time passing', 'Coach careers', 'Coaches of a past season']);
    for (const row of complete) {
        expect(row.seasons).toEqual([row.exampleRows, { season: 2026, full: 138, shown: 5, hidden: 133 }]);
    }
    expect(report.guestChanges.filter(row => !row.exampleRows).every(row => row.seasons.length === 0)).toBe(true);
    expect(markdown(report)).toContain('5 / 131');
    expect(markdown(report)).toContain('2026 | 138 | 5 | 133 | 113');
});

test('player search captures separate complete answers from bounded all-time passing boards', () => {
    expect(report.playerBoards.searches.map(r => r.matches)).toEqual([13, 2]);
    expect(report.playerBoards.passing).toEqual([
        { league: 'cfb', sample: 5, qualified: 131, limit: 100, hidden: 95 },
        { league: 'nfl', sample: 5, qualified: 5, limit: 100, hidden: null },
    ]);
    expect(markdown(report)).toContain('3,600+ passing yards | 13 | 8 | 0');
    expect(markdown(report)).toContain('NFL | 5 | 100 | Unknown');
});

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
    expect(report.review).toEqual(expect.arrayContaining(['nba-team-cap-sheet', 'bball-season-search', 'bball-similar-players']));
    expect(report.review).not.toContain('bball-war');
    expect(report.review).not.toContain('player-pass-direction');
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
        // Team Leaders is Plus in every view once Plus launched (owner 2026-12-31)
        expect(row.launch.label).toBe('Plus');
        expect(report.descriptions.find(d => d.scope === league)!.names.includes(row.name)).toBe(true);
    }
});

test('the value comparison shows profile and WAR access on the same player-season in each league', () => {
    expect(markdown(report)).toContain('| League | Player profile | Player WAR |');
    for (const { scope, profile, war } of report.valueReview) {
        expect(profile.path).toBe(war.path);
        expect(profile.guests).toEqual({ public: ['cfb', 'nfl'].includes(scope) ? 'Open' : 'Off', preview: 'Open', launch: 'Open' });
        expect(profile.plus).toBe('Open');
        expect(war.guest).toBe(scope === 'nfl' ? 'Open' : 'Plus');
        expect(report.rows.filter(row => row.path === war.path && row.kind !== 'panel')).toHaveLength(1);
    }
});

test('wins and odds use the exact team-season in the owner preview, even after the season rolls over', () => {
    for (const { scope, wins, history } of report.marketReview) {
        const team = samples.find(s => s.basketballSection?.kind === 'outlook' && s.basketballSection.league === scope)!;
        expect(wins.path).toBe(team.path);
        expect(history.path).toBe(team.path);
        expect(new URL(team.path, 'https://gameonpaper.com').searchParams.has('season')).toBe(true);
    }
});

test('review compares the same rated basketball seasons, with college RAPM kept separate from BPM', () => {
    const rows = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/player-war.json.gz', import.meta.url))).toString());
    expect(report.valueReview).toHaveLength(6);
    for (const { scope, war, form, bpm, impact, warBoard } of report.valueReview) {
        expect(war.guests).toEqual({ public: 'Off', preview: 'Open', launch: scope === 'nfl' ? 'Open' : 'Plus' });
        expect([war.plus, form.plus]).toEqual(['Open', 'Open']);
        if (scope === 'cfb' || scope === 'nfl') {
            expect(form.guest).toBe('Teaser');
            expect(warBoard).toBeNull();
            continue;
        }
        const college = scope === 'mbb' || scope === 'wbb';
        const season = rows[college ? scope + 'Team' : scope][0];
        expect(Number.isFinite(season.war)).toBe(true);
        expect(war.path).toBe('/' + scope + '/players/' + season.player_id + '?season=' + season.season);
        expect([war.guest, warBoard?.guest, bpm?.guest, form.guest]).toEqual(['Plus', 'Plus', 'Open', 'Open']);
        expect(impact?.name).toContain(college ? 'RAPM' : 'BPM');
        expect(impact?.guest).toBe(college ? 'Plus' : 'Open');
    }
});

test('guest policy compares matching examples and separates missing coverage from gated access', () => {
    const parity = report.guestParity;
    expect(parity.map(r => r.examples.length)).toEqual([6, 6, 6, 6, 6, 4, 4, 4, 4, 4]);
    expect(parity.filter(r => r.differences.includes('launch')).map(r => r.name)).toEqual([
        'Player WAR', 'Form', 'Simulated odds history',
    ]);
    expect(parity.filter(r => r.changes.length).map(r => r.changes)).toEqual([
        ['cfb', 'nba', 'wnba', 'mbb', 'wbb'], ['mbb', 'wbb'],
    ]);
    const wins = parity.find(r => r.name === 'Projected wins history')!.examples;
    expect(wins.map(e => e.scope)).toEqual(BASKETBALL_LEAGUES);
    expect(wins.every(e => e.launch === 'Open')).toBe(true);
    const props = parity.find(r => r.name === 'Player props')!.examples;
    expect(props.map(e => e.scope).sort()).toEqual(['mbb', 'nba', 'nfl', 'wnba']);
    expect(props.every(e => e.launch === 'Restricted')).toBe(true);
    expect(markdown(report)).toContain('Guest policy differences');
});

test.each([
    ['nba', '401909088'], ['wnba', '401856902'], ['mbb', '401823353'], ['wbb', '401812873'],
])('%s requires a continuous play sequence even when the missing play scored no points', (league, id) => {
    const file = new URL('./fixtures/game-flow-' + league + '-' + id + '.json.gz', import.meta.url);
    const game = JSON.parse(gunzipSync(readFileSync(file)).toString());
    const replay = () => replayGuestScoring(league, id, JSON.stringify(game));
    const index = game.pbp.findIndex((p: { scoring_play: boolean }, i: number) => i > 0 && !p.scoring_play);
    expect(index).toBeGreaterThan(0);
    const [removed] = game.pbp.splice(index, 1);
    expect(replay).toThrow('play order');
    game.pbp.splice(index, 0, removed);
    if (league === 'nba' || league === 'wnba') {
        removed.id = game.pbp[0].id;
        expect(replay).toThrow('duplicate play');
    } else {
        expect(replay).not.toThrow();
    }
});

test('a final score cannot validate a miscredited score or an unmarked basket', () => {
    const read = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/' + name + '.json.gz', import.meta.url))).toString());
    const game = read('game-401729745');
    const score = game.scoringPlays[0];
    const originalId = score.id;
    score.id = game.scoringPlays[1].id;
    expect(() => replayGuestScoring('cfb', '401729745', JSON.stringify(game))).toThrow('duplicate play');
    score.id = originalId;
    game.scoringPlays[0].team.id = game.scoringPlays[1].team.id;
    expect(() => replayGuestScoring('cfb', '401729745', JSON.stringify(game))).toThrow('scoring team');
    const hoops = read('game-flow-mbb-401823353');
    const made = hoops.pbp.find((r: { scoring_play: boolean }) => r.scoring_play);
    const replay = () => replayGuestScoring('mbb', '401823353', JSON.stringify(hoops));
    const original = { ...made };
    made.id = Number('401812873' + String(made.id).slice(9));
    expect(replay).toThrow('play identity');
    made.id = original.id;
    made.scoring_play = false;
    expect(replay).toThrow('scoring marker');
    Object.assign(made, original, { score_value: 0 });
    expect(replay).toThrow('scoring value');
    Object.assign(made, original, { team_id: null });
    expect(replay).toThrow('scoring team');
});

test('largest leads match both sides of six captured finals, including a team that never led', () => {
    const margins = Object.fromEntries(report.guestBaseline.map(({ scope, scoring }) =>
        [scope, [scoring.homeLead, scoring.awayLead]]));
    expect(margins).toEqual({ cfb: [20, 14], nfl: [0, 18], nba: [13, 22], wnba: [8, 5], mbb: [4, 6], wbb: [8, 13] });
});

test('all four model examples match captured rated priors, independently of market rights', () => {
    const read = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/' + name + '.json.gz', import.meta.url))).toString());
    const { rated_priors } = read('pregame-projection');
    const propsGames = read('player-props');
    expect(report.nflProps).toMatchObject({ guest: 'Restricted', plus: 'Restricted' });
    expect(markdown(report)).toContain('NFL player props');
    expect(report.marketReview).toHaveLength(4);
    for (const { scope, forecast, wins, history, props, lines } of report.marketReview) {
        expect(wins).toMatchObject({ path: history.path, full: 'Free', guest: 'Open', plus: 'Open' });
        expect(history.guest).toBe(['mbb', 'wbb'].includes(scope) ? 'Plus' : 'Open');
        const key = Object.keys(rated_priors).find(k => k.startsWith(scope + '.') && k.endsWith('.' + forecast.path.split('/').at(-1)))!;
        const row = rated_priors[key][0];
        const value = scope === 'nba' || scope === 'wnba' ? row.wp_prior_home_prob : row.rated_home_prob;
        expect(value).toBeGreaterThan(0);
        expect(value).toBeLessThan(1);
        expect([forecast.plus, lines.plus]).toEqual(['Open', 'Restricted']);
        if (props) expect(props.plus).toBe('Restricted');
        expect([forecast.guest, lines.guest]).toEqual(['Open', 'Restricted']);
        if (scope === 'nba' || scope === 'mbb') {
            const capture = propsGames[scope + '-' + props!.path.split('/').at(-1)];
            expect(capture.rows.length).toBe(scope === 'nba' ? 77 : 28);
        }
        if (scope === 'wbb') expect(props).toBeNull();
    }
    expect(markdown(report)).toContain('Unavailable');
});

test('modeled access distinguishes forecasts, simulation history and market quotes', () => {
    for (const scope of BASKETBALL_LEAGUES) {
        expect(find(scope, 'Pregame win probability').launch.label).toBe('Free');
        const history = find(scope, 'Simulated odds history');
        expect(history.preview.label).toBe('Free');
        expect(history.launch.label).toBe(['mbb', 'wbb'].includes(scope) ? 'Plus' : 'Free');
        expect(find(scope, 'Lines and markets').launch.label).toBe('analyst, pro, program, agency');
    }
    for (const scope of ['nba', 'wnba', 'mbb', 'nfl']) {
        const panel = find(scope, 'Player props');
        expect(panel.launch.label).toBe('analyst, pro, program, agency');
        expect(panel.launch.tiers[1]).toEqual({ tier: 'plus', access: 'Restricted' });
    }
    expect(report.rows.some(row => row.scope === 'wbb' && row.name === 'Player props')).toBe(false);
    expect(find('nfl', 'Next Gen Stats season').launch.label).toBe('Free');
    expect(find('nfl', 'Next Gen Stats week').launch.label).toBe('Plus');
    for (const name of ['Next Gen Stats season', 'Next Gen Stats week']) {
        expect(find('nfl', name).gates).toContain('counsel-ngs-licensing');
    }
});

test('neither add-on nor their combination overrides the roster or licensed download tier', () => {
    const tiers = ['analyst', 'pro', 'program', 'agency'];
    const choices = (name: string) => report.professional.find(row => row.name === name)!.choices;
    expect(choices('Coach dossier').map(c => c.addons)).toEqual([[], ['portal'], ['dossier'], ['portal', 'dossier']]);
    expect(choices('Coach dossier').map(c => c.allowed)).toEqual([[], [], tiers, tiers]);
    for (const name of ['Portal board', "Men's college basketball portal board"]) {
        expect(choices(name).map(c => c.allowed)).toEqual([[], tiers, [], tiers]);
    }
    for (const name of ['Rosters', "Men's college basketball roster PDF"]) {
        for (const choice of choices(name)) expect(choice.allowed).toEqual(['pro', 'program']);
    }
    for (const choice of choices('PFF download')) expect(choice.allowed).toEqual(['program', 'agency']);
    expect(markdown(report)).toContain('| Coach dossier | None | None | analyst, pro, program, agency | analyst, pro, program, agency |');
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

test('a guest can reach scores, a game and comparable teams in all six modeled plans', () => {
    expect(report.guestBaseline.map(r => r.scope)).toEqual(PLUS_EXPORT_LEAGUES);
    const events = { cfb: [14, 2], nfl: [9, 0], nba: [123, 16], wnba: [98, 17], mbb: [102, 23], wbb: [89, 15] };
    for (const { scope, steps, text, timelineOpen, scoring } of report.guestBaseline) {
        expect(scoring.ties).toBe({ cfb: 0, nfl: 0, nba: 8, wnba: 15, mbb: 15, wbb: 15 }[scope]);
        expect([scoring.scores, scoring.changes]).toEqual(events[scope]);
        expect(timelineOpen).toBe(true);
        const id = steps[1].path.split('/').at(-1);
        const football = scope === 'cfb' || scope === 'nfl';
        const filename = football ? 'game-' + id + (scope === 'nfl' ? '-nfl' : '') : 'game-flow-' + scope + '-' + id;
        const capture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/' + filename + '.json.gz', import.meta.url))).toString());
        if (football) {
            const sides = capture.header.competitions[0].competitors;
            const last = capture.scoringPlays.at(-1);
            expect(capture.scoringPlays.length).toBeGreaterThan(1);
            for (const team of sides) expect(last[team.homeAway + 'Score']).toBe(Number(team.score));
        } else {
            const final = capture.schedule[0];
            expect(capture.flow).toHaveLength(2);
            expect(capture.pbp.at(-1)).toMatchObject({ home_score: final.home_score, away_score: final.away_score });
        }
        expect(steps.map(s => s.launch)).toEqual(['Open', 'Open', 'Open']);
        expect(steps[1].path).toMatch(/\/game\/\d+$/);
        expect(markdown(report)).toContain(text);
    }
});

test.each(['cfb', 'nfl'])('%s board links and both chart axes agree across launch audiences', league => {
    const prefix = league === 'cfb' ? '' : '/nfl';
    const flags = find(league, 'One-season teams').flags;
    for (const tier of audiences) {
        const access = (path: string) => inspect({ name: 'Metric', path: prefix + path, flags }, { tier, surface: 'launch', addons: [] }).access;
        for (const stat of ['havoc_off', 'havoc_def', 'havoc_off_rank', 'havoc_def_rank', 'havoc_off_rush', 'havoc_def_pass', 'line_yards_off_rush']) {
            const free = /^havoc_(off|def)(_rank)?$/.test(stat);
            const expected = free || tier !== 'guest' ? 'Open' : 'Plus';
            // Team Leaders answers any guest view with its teaser (owner 2026-12-31), a Plus stat's with the Plus card
            expect(access('/leaders/teams?season=2025&sort=' + stat), stat).toBe(free && tier === 'guest' ? 'Teaser' : expected);
            for (const axis of ['x', 'y']) expect(access('/charts/builder?season=2025&' + axis + '=' + stat), stat).toBe(expected);
        }
    }
});
