import '../helpers/basketballPreview';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import Header from '../../src/components/Header.astro';
import { describeBballNav } from '../helpers/headerOutline';

// The NBA Header (the 2026-12-11 regroup): Scoreboard · Leaderboards ▾ · Season ▾ · Teams · Players · Tools ▾, each entry
// behind the flag that gates its page (basketball/config.ts BASKETBALL_NAV)
describeBballNav('nba', {
    allOn: [
        'Scoreboard /nba/scoreboard',
        'Leaderboards ▾',
        '  # Players',
        '  Impact (RAPM, SPM, BPM) /nba/leaderboards?board=impact',
        '  Wins Above Replacement /nba/leaderboards?board=value',
        '  Shot Making /nba/leaderboards?board=poe',
        '  Skill Scores /nba/players/skills',
        '  Player Ranks /nba/players/ranks',
        '  Ratings by Date /nba/players/ratings',
        '  Shot Defense /nba/players/shot-defense',
        '  Best Stretches /nba/players/stretches',
        '  Multi-Year Impact /nba/players/multi-year',
        '  Recent Form /nba/leaders',
        '  Career Leaders /nba/all-time/players/pts',
        '  # Teams',
        '  Team Ratings /nba/leaderboards?board=teams&group=ratings',
        '  Four Factors /nba/leaderboards?board=teams&group=factors',
        '  Team Strength /nba/leaderboards?board=teams&group=strength',
        '  Game Flow /nba/leaderboards?board=teams&group=flow',
        '  Lineups /nba/leaderboards?board=lineups',
        '  # Coaches',
        '  Coaches /nba/coaches',
        '  Timeout Habits /nba/teams/timeouts?view=coaches',
        'Season ▾',
        '  The Daily /nba/daily',
        '  Mini Games /nba/play',
        '  Standings /nba/standings',
        '  Teams Tonight /nba/teams/tonight',
        '  Projected Box Scores /nba/projections',
        '  Projected Minutes /nba/players/minutes',
        '  Playoffs /nba/series',
        '  NBA Cup /nba/cup',
        '  Best Games /nba/best-games',
        'Teams /nba/teams',
        'Players /nba/players',
        'Tools ▾',
        '  Game Finder /nba/games/find',
        '  Compare Players /nba/players/compare',
        '  Player Table /nba/players/table',
        '  Compare Teams /nba/teams/compare', '  Lineup Finder /nba/lineups/find', '  Lineup Builder /nba/lineups/build', '  Trade Builder /nba/teams/trade',
        '  Shot Charts /nba/shots',
        '  Scatter Plot /nba/scatter',
        '  Glossary /nba/glossary',
        '  Data & Sources /nba/data-sources',
        '  Changelog /nba/changelog',
    ],
    allOff: [
        'Scoreboard /nba/scoreboard',
        'Leaderboards ▾',
        '  # Players',
        '  Recent Form /nba/leaders',
        'Teams /nba/teams',
        'Players /nba/players',
        'Tools ▾',
        '  Scatter Plot /nba/scatter',
        '  Glossary /nba/glossary',
        '  Data & Sources /nba/data-sources',
        '  Changelog /nba/changelog',
    ],
    gone: {
        'bball-leaderboards-v2': [
            '  Impact (RAPM, SPM, BPM) /nba/leaderboards?board=impact',
            '  Wins Above Replacement /nba/leaderboards?board=value',
            '  Shot Making /nba/leaderboards?board=poe',
            '  # Teams',
            '  Team Ratings /nba/leaderboards?board=teams&group=ratings',
            '  Four Factors /nba/leaderboards?board=teams&group=factors',
            '  Team Strength /nba/leaderboards?board=teams&group=strength',
            '  Game Flow /nba/leaderboards?board=teams&group=flow',
            '  Lineups /nba/leaderboards?board=lineups',
        ],
        'bball-war-boards': [
            '  Wins Above Replacement /nba/leaderboards?board=value',
            '  Shot Making /nba/leaderboards?board=poe',
        ],
        'bball-coaches': [
            '  Coaches /nba/coaches',
        ],
        'bball-college-coaches': [],
        'bball-playoff-picture': [
            '  Standings /nba/standings',
        ],
        'bball-series': [
            '  Playoffs /nba/series',
        ],
        'bball-nba-cup': [
            '  NBA Cup /nba/cup',
        ],
        'bball-best-games': [
            '  Best Games /nba/best-games',
        ],
        'bball-daily': [
            '  The Daily /nba/daily',
        ],
        'bball-mini-games': ['  Mini Games /nba/play'],
        'bball-compare': [
            '  Compare Players /nba/players/compare',
        ],
        'bball-team-compare': [
            '  Compare Teams /nba/teams/compare',
        ],
        'bball-league-shots': [
            '  Shot Charts /nba/shots',
        ],
        'bball-bracketology': [],
        'bball-all-time': [
            '  Career Leaders /nba/all-time/players/pts',
        ],
        'bball-conferences': [],
        'bball-team-tonight': ['  Teams Tonight /nba/teams/tonight'],
        'bball-projected-box': ['  Projected Box Scores /nba/projections'],
        'bball-league-minutes': ['  Projected Minutes /nba/players/minutes'],
        'bball-player-table': ['  Player Table /nba/players/table'],
        'bball-skills': ['  Skill Scores /nba/players/skills'],
        'bball-lineup-finder': ['  Lineup Finder /nba/lineups/find'],
        'bball-lineup-builder': ['  Lineup Builder /nba/lineups/build'],
        'bball-trade-builder': ['  Trade Builder /nba/teams/trade'],
        'bball-past-ratings': ['  Ratings by Date /nba/players/ratings'],
        'bball-player-rank-table': ['  Player Ranks /nba/players/ranks'],
        'bball-timeout-habits': ['  Timeout Habits /nba/teams/timeouts?view=coaches'],
        'bball-best-stretches': ['  Best Stretches /nba/players/stretches'],
        'bball-multi-year-impact': ['  Multi-Year Impact /nba/players/multi-year'],
        'bball-shot-defense': ['  Shot Defense /nba/players/shot-defense'],
        'game-finder': [
            '  Game Finder /nba/games/find',
        ],
    },
});

describe('the NBA Header', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    test('no featured-team entry: the Nets page stays off the menu', async () => {
        const html = await container.renderToString(Header, { locals: { league: 'nba', preview: true } as App.Locals });
        expect(html).not.toContain('>Nets<');
    });
});
