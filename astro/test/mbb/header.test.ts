import '../helpers/basketballPreview';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import Header from '../../src/components/Header.astro';
import { describeBballNav } from '../helpers/headerOutline';

// The MBB Header (the 2026-12-11 regroup): Scoreboard · Leaderboards ▾ · Season ▾ · Teams · Players · Tools ▾, each entry
// behind the flag that gates its page (basketball/config.ts BASKETBALL_NAV)
describeBballNav('mbb', {
    allOn: [
        'Scoreboard /mbb/scoreboard',
        'Leaderboards ▾',
        '  # Players',
        '  Impact (RAPM) /mbb/leaderboards?board=impact',
        '  Wins Above Replacement /mbb/leaderboards?board=value',
        '  Shot Making /mbb/leaderboards?board=poe',
        '  Recent Form /mbb/leaders',
        '  Career Leaders /mbb/all-time/players/pts',
        '  # Teams',
        '  Team Ratings /mbb/leaderboards?board=teams&group=ratings',
        '  Four Factors /mbb/leaderboards?board=teams&group=factors',
        '  Team Strength /mbb/leaderboards?board=teams&group=strength',
        '  Game Flow /mbb/leaderboards?board=teams&group=flow',
        '  Lineups /mbb/leaderboards?board=lineups',
        '  # Coaches',
        '  Coaches /mbb/coaches',
        'Season ▾',
        '  Tournaments /mbb/tournaments',
        '  Conferences /mbb/conferences', '  Best Games /mbb/best-games',
        'Teams /mbb/teams',
        'Players /mbb/players',
        'Tools ▾',
        '  Game Finder /mbb/games/find',
        '  Compare Players /mbb/players/compare',
        '  Compare Teams /mbb/teams/compare', '  Lineup Finder /mbb/lineups/find',
        '  Shot Charts /mbb/shots',
        '  Scatter Plot /mbb/scatter',
        '  Bracketology /mbb/bracketology',
        '  Glossary /mbb/glossary',
        '  Data & Sources /mbb/data-sources',
        '  Changelog /mbb/changelog',
    ],
    allOff: [
        'Scoreboard /mbb/scoreboard',
        'Leaderboards ▾',
        '  # Players',
        '  Recent Form /mbb/leaders',
        'Teams /mbb/teams',
        'Players /mbb/players',
        'Tools ▾',
        '  Scatter Plot /mbb/scatter',
        '  Glossary /mbb/glossary',
        '  Data & Sources /mbb/data-sources',
        '  Changelog /mbb/changelog',
    ],
    gone: {
        'bball-leaderboards-v2': [
            '  Impact (RAPM) /mbb/leaderboards?board=impact',
            '  Wins Above Replacement /mbb/leaderboards?board=value',
            '  Shot Making /mbb/leaderboards?board=poe',
            '  # Teams',
            '  Team Ratings /mbb/leaderboards?board=teams&group=ratings',
            '  Four Factors /mbb/leaderboards?board=teams&group=factors',
            '  Team Strength /mbb/leaderboards?board=teams&group=strength',
            '  Game Flow /mbb/leaderboards?board=teams&group=flow',
            '  Lineups /mbb/leaderboards?board=lineups',
        ],
        'bball-war-boards': [
            '  Wins Above Replacement /mbb/leaderboards?board=value',
            '  Shot Making /mbb/leaderboards?board=poe',
        ],
        'bball-coaches': [],
        'bball-college-coaches': [
            '  # Coaches',
            '  Coaches /mbb/coaches',
        ],
        'bball-playoff-picture': [],
        'bball-series': [
            '  Tournaments /mbb/tournaments',
        ],
        'bball-nba-cup': [],
        'bball-best-games': [
            '  Best Games /mbb/best-games',
        ],
        'bball-daily': [],
        'bball-compare': [
            '  Compare Players /mbb/players/compare',
        ],
        'bball-team-compare': [
            '  Compare Teams /mbb/teams/compare',
        ],
        'bball-league-shots': [
            '  Shot Charts /mbb/shots',
        ],
        'bball-bracketology': [
            '  Bracketology /mbb/bracketology',
        ],
        'bball-all-time': [
            '  Career Leaders /mbb/all-time/players/pts',
        ],
        'bball-conferences': ['  Conferences /mbb/conferences'],
        'bball-player-table': [],
        'bball-lineup-finder': ['  Lineup Finder /mbb/lineups/find'],
        'bball-lineup-builder': [],
        'bball-mini-games': [],
        'bball-team-tonight': [],
        'bball-projected-box': [],
        'bball-league-minutes': [],
        'bball-skills': [],
        'bball-trade-builder': [],
        'bball-past-ratings': [],
        'bball-player-rank-table': [],
        'bball-timeout-habits': [],
        'bball-best-stretches': [],
        'bball-multi-year-impact': [],
        'bball-shot-defense': [],
        'game-finder': [
            '  Game Finder /mbb/games/find',
        ],
    },
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

describe('the MBB Header', () => {
    test('no featured-team entry, a switch that includes the other basketball leagues', async () => {
        const html = await container.renderToString(Header, { locals: { league: 'mbb', preview: true } as App.Locals });
        expect(html).not.toContain('>Nets<');
        expect(html).toContain('title="Switch league"');
        for (const href of ['href="/"', 'href="/nfl"', 'href="/nba"', 'href="/wnba"']) expect(html).toContain(href);
    });
    test("a public football viewer's Header does not offer MBB while it is in preview", async () => {
        const html = await container.renderToString(Header, { locals: { league: 'cfb' } as App.Locals });
        expect(html).not.toContain('href="/mbb"');
    });
    test('a football viewer in preview mode is offered MBB (BB-G31)', async () => {
        const html = await container.renderToString(Header, { locals: { league: 'cfb', preview: true } as App.Locals });
        expect(html).toContain('href="/mbb"');
    });
});
