import '../helpers/basketballPreview';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import Header from '../../src/components/Header.astro';
import { describeBballNav } from '../helpers/headerOutline';

// The WNBA Header (the 2026-12-11 regroup): Scoreboard · Leaderboards ▾ · Season ▾ · Teams · Players · Tools ▾, each entry
// behind the flag that gates its page (basketball/config.ts BASKETBALL_NAV)
describeBballNav('wnba', {
    allOn: [
        'Scoreboard /wnba/scoreboard',
        'Leaderboards ▾',
        '  # Players',
        '  Impact (RAPM, SPM, BPM) /wnba/leaderboards?board=impact',
        '  Wins Above Replacement /wnba/leaderboards?board=value',
        '  Shot Making /wnba/leaderboards?board=poe',
        '  Player Ranks /wnba/players/ranks',
        '  Ratings by Date /wnba/players/ratings',
        '  Recent Form /wnba/leaders',
        '  Career Leaders /wnba/all-time/players/pts',
        '  # Teams',
        '  Team Ratings /wnba/leaderboards?board=teams&group=ratings',
        '  Four Factors /wnba/leaderboards?board=teams&group=factors',
        '  Team Strength /wnba/leaderboards?board=teams&group=strength',
        '  Game Flow /wnba/leaderboards?board=teams&group=flow',
        '  Lineups /wnba/leaderboards?board=lineups',
        '  # Coaches',
        '  Coaches /wnba/coaches',
        'Season ▾',
        '  The Daily /wnba/daily',
        '  Mini Games /wnba/play',
        '  Standings /wnba/standings',
        '  Playoffs /wnba/series',
        '  Best Games /wnba/best-games',
        'Teams /wnba/teams',
        'Players /wnba/players',
        'Tools ▾',
        '  Game Finder /wnba/games/find',
        '  Compare Players /wnba/players/compare',
        '  Player Table /wnba/players/table',
        '  Compare Teams /wnba/teams/compare', '  Lineup Finder /wnba/lineups/find',
        '  Shot Charts /wnba/shots',
        '  Scatter Plot /wnba/scatter',
        '  Glossary /wnba/glossary',
        '  Data & Sources /wnba/data-sources',
        '  Changelog /wnba/changelog',
    ],
    allOff: [
        'Scoreboard /wnba/scoreboard',
        'Leaderboards ▾',
        '  # Players',
        '  Recent Form /wnba/leaders',
        'Teams /wnba/teams',
        'Players /wnba/players',
        'Tools ▾',
        '  Scatter Plot /wnba/scatter',
        '  Glossary /wnba/glossary',
        '  Data & Sources /wnba/data-sources',
        '  Changelog /wnba/changelog',
    ],
    gone: {
        'bball-leaderboards-v2': [
            '  Impact (RAPM, SPM, BPM) /wnba/leaderboards?board=impact',
            '  Wins Above Replacement /wnba/leaderboards?board=value',
            '  Shot Making /wnba/leaderboards?board=poe',
            '  # Teams',
            '  Team Ratings /wnba/leaderboards?board=teams&group=ratings',
            '  Four Factors /wnba/leaderboards?board=teams&group=factors',
            '  Team Strength /wnba/leaderboards?board=teams&group=strength',
            '  Game Flow /wnba/leaderboards?board=teams&group=flow',
            '  Lineups /wnba/leaderboards?board=lineups',
        ],
        'bball-war-boards': [
            '  Wins Above Replacement /wnba/leaderboards?board=value',
            '  Shot Making /wnba/leaderboards?board=poe',
        ],
        'bball-coaches': [
            '  # Coaches',
            '  Coaches /wnba/coaches',
        ],
        'bball-college-coaches': [],
        'bball-playoff-picture': [
            '  Standings /wnba/standings',
        ],
        'bball-series': [
            '  Playoffs /wnba/series',
        ],
        'bball-nba-cup': [],
        'bball-best-games': [
            '  Best Games /wnba/best-games',
        ],
        'bball-daily': [
            '  The Daily /wnba/daily',
        ],
        'bball-mini-games': ['  Mini Games /wnba/play'],
        'bball-compare': [
            '  Compare Players /wnba/players/compare',
        ],
        'bball-team-compare': [
            '  Compare Teams /wnba/teams/compare',
        ],
        'bball-league-shots': [
            '  Shot Charts /wnba/shots',
        ],
        'bball-bracketology': [],
        'bball-all-time': [
            '  Career Leaders /wnba/all-time/players/pts',
        ],
        'bball-conferences': [],
        'bball-player-table': ['  Player Table /wnba/players/table'],
        'bball-lineup-finder': ['  Lineup Finder /wnba/lineups/find'],
        'bball-lineup-builder': [],
        'bball-team-tonight': [],
        'bball-projected-box': [],
        'bball-league-minutes': [],
        'bball-skills': [],
        'bball-trade-builder': [],
        'bball-past-ratings': ['  Ratings by Date /wnba/players/ratings'],
        'bball-player-rank-table': ['  Player Ranks /wnba/players/ranks'],
        'bball-timeout-habits': [],
        'bball-best-stretches': [],
        'bball-multi-year-impact': [],
        'bball-shot-defense': [],
        'game-finder': [
            '  Game Finder /wnba/games/find',
        ],
    },
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

describe('the WNBA Header', () => {
    test('no featured-team entry, a switch to every admitted league', async () => {
        const html = await container.renderToString(Header, { locals: { league: 'wnba', preview: true } as App.Locals });
        expect(html).not.toContain('>Nets<');
        expect(html).toContain('title="Switch league"');
        for (const href of ['href="/"', 'href="/nfl"', 'href="/nba"']) expect(html).toContain(href);
    });
    test("a public football viewer's Header does not offer the WNBA while it is in preview", async () => {
        const html = await container.renderToString(Header, { locals: { league: 'cfb' } as App.Locals });
        expect(html).not.toContain('href="/wnba"');
    });
    test('a football viewer in preview mode is offered the WNBA (BB-G31)', async () => {
        const html = await container.renderToString(Header, { locals: { league: 'cfb', preview: true } as App.Locals });
        expect(html).toContain('href="/wnba"');
    });
});
