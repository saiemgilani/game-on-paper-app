import '../helpers/basketballPreview';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import Header from '../../src/components/Header.astro';
import { describeBballNav } from '../helpers/headerOutline';

// The WBB Header (the 2026-12-11 regroup): Scoreboard · Leaderboards ▾ · Season ▾ · Teams · Players · Tools ▾, each entry
// behind the flag that gates its page (basketball/config.ts BASKETBALL_NAV)
describeBballNav('wbb', {
    allOn: [
        'Scoreboard /wbb/scoreboard',
        'Leaderboards ▾',
        '  # Players',
        '  Impact (RAPM) /wbb/leaderboards?board=impact',
        '  Wins Above Replacement /wbb/leaderboards?board=value',
        '  Shot Making /wbb/leaderboards?board=poe',
        '  Recent Form /wbb/leaders',
        '  Career Leaders /wbb/all-time/players/pts',
        '  # Teams',
        '  Team Ratings /wbb/leaderboards?board=teams&group=ratings',
        '  Four Factors /wbb/leaderboards?board=teams&group=factors',
        '  Team Strength /wbb/leaderboards?board=teams&group=strength',
        '  Game Flow /wbb/leaderboards?board=teams&group=flow',
        '  Lineups /wbb/leaderboards?board=lineups',
        '  # Coaches',
        '  Coaches /wbb/coaches',
        'Season ▾',
        '  Tournaments /wbb/tournaments',
        '  Conferences /wbb/conferences', '  Best Games /wbb/best-games',
        'Teams /wbb/teams',
        'Players /wbb/players',
        'Tools ▾',
        '  Game Finder /wbb/games/find',
        '  Compare Players /wbb/players/compare',
        '  Compare Teams /wbb/teams/compare', '  Lineup Finder /wbb/lineups/find',
        '  Shot Charts /wbb/shots',
        '  Scatter Plot /wbb/scatter',
        '  Bracketology /wbb/bracketology',
        '  Glossary /wbb/glossary',
        '  Data & Sources /wbb/data-sources',
        '  Changelog /wbb/changelog',
    ],
    allOff: [
        'Scoreboard /wbb/scoreboard',
        'Leaderboards ▾',
        '  # Players',
        '  Recent Form /wbb/leaders',
        'Teams /wbb/teams',
        'Players /wbb/players',
        'Tools ▾',
        '  Scatter Plot /wbb/scatter',
        '  Glossary /wbb/glossary',
        '  Data & Sources /wbb/data-sources',
        '  Changelog /wbb/changelog',
    ],
    gone: {
        'bball-leaderboards-v2': [
            '  Impact (RAPM) /wbb/leaderboards?board=impact',
            '  Wins Above Replacement /wbb/leaderboards?board=value',
            '  Shot Making /wbb/leaderboards?board=poe',
            '  # Teams',
            '  Team Ratings /wbb/leaderboards?board=teams&group=ratings',
            '  Four Factors /wbb/leaderboards?board=teams&group=factors',
            '  Team Strength /wbb/leaderboards?board=teams&group=strength',
            '  Game Flow /wbb/leaderboards?board=teams&group=flow',
            '  Lineups /wbb/leaderboards?board=lineups',
        ],
        'bball-war-boards': [
            '  Wins Above Replacement /wbb/leaderboards?board=value',
            '  Shot Making /wbb/leaderboards?board=poe',
        ],
        'bball-coaches': [],
        'bball-college-coaches': [
            '  # Coaches',
            '  Coaches /wbb/coaches',
        ],
        'bball-playoff-picture': [],
        'bball-series': [
            '  Tournaments /wbb/tournaments',
        ],
        'bball-nba-cup': [],
        'bball-best-games': [
            '  Best Games /wbb/best-games',
        ],
        'bball-daily': [],
        'bball-compare': [
            '  Compare Players /wbb/players/compare',
        ],
        'bball-team-compare': [
            '  Compare Teams /wbb/teams/compare',
        ],
        'bball-league-shots': [
            '  Shot Charts /wbb/shots',
        ],
        'bball-bracketology': [
            '  Bracketology /wbb/bracketology',
        ],
        'bball-all-time': [
            '  Career Leaders /wbb/all-time/players/pts',
        ],
        'bball-conferences': ['  Conferences /wbb/conferences'],
        'bball-player-table': [],
        'bball-lineup-finder': ['  Lineup Finder /wbb/lineups/find'],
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
            '  Game Finder /wbb/games/find',
        ],
    },
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

describe('the WBB Header', () => {
    test('no featured-team entry, a switch that includes the other basketball leagues', async () => {
        const html = await container.renderToString(Header, { locals: { league: 'wbb', preview: true } as App.Locals });
        expect(html).not.toContain('>Nets<');
        expect(html).toContain('title="Switch league"');
        for (const href of ['href="/"', 'href="/nfl"', 'href="/nba"', 'href="/wnba"', 'href="/mbb"']) expect(html).toContain(href);
    });
    test("a public football viewer's Header does not offer WBB while it is in preview", async () => {
        const html = await container.renderToString(Header, { locals: { league: 'cfb' } as App.Locals });
        expect(html).not.toContain('href="/wbb"');
    });
    test('a football viewer in preview mode is offered WBB (BB-G31)', async () => {
        const html = await container.renderToString(Header, { locals: { league: 'cfb', preview: true } as App.Locals });
        expect(html).toContain('href="/wbb"');
    });
});
