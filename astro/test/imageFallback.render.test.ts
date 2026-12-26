/**
 * ACC-2026-0153 ('image-fallback', on) on the real scoreboard render (fixtures/README.md: cfb/scoreboard-2026-w13.json,
 * nfl/scoreboard-20261129.json), one game's competitors turned into the TBD placeholders ESPN sends for an unset playoff
 * slot (id 0, "TBD"), as myTeams.render.test.ts does. On, the page gains the Footer's one inline script and the TBD
 * logos become the site's shield; off, it is byte-for-byte today's.
 */
import { JSDOM } from 'jsdom';
import { gamesOnPage } from '../src/utils/myTeams';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { FALLBACK_SRC, imageFallbackScript } from '../src/utils/imageFallback';
import INSTALL from '../src/utils/imageFallback.inline.js?raw';

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const FIXTURES = { cfb: 'cfb/scoreboard-2026-w13.json', nfl: 'nfl/scoreboard-20261129.json' } as const;
const withTbd = (league: 'cfb' | 'nfl') => {
    const games = JSON.parse(readFileSync(new URL(`./fixtures/${FIXTURES[league]}`, import.meta.url), 'utf8')).content.sbData.events;
    for (const c of games[0].competitions[0].competitors) { c.id = '0'; c.team.id = '0'; c.team.abbreviation = 'TBD'; }
    return games;
};
async function scoreboard(league: 'cfb' | 'nfl', locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: 13, isScoreboard: true, games: withTbd(league) },
        request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/`),
        locals: { ...(league === 'nfl' ? { league } : {}), ...locals } as any,
    });
    return html.replace(/ uid="[^"]*"/g, '');  // Astro's island ids are random per render
}
const ESPN_DEFAULT = 'https://a.espncdn.com/combiner/i?img=/i/teamlogos/default-team-logo-500.png&amp;h=80&amp;w=80';
const SCRIPT = /<script data-flag="image-fallback">[\s\S]*?<\/script>/;
const OFF = { flagOverrides: { 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false } };

describe.each(['cfb', 'nfl'] as const)('%s scoreboard with a TBD game', (league) => {
    test('off: no script, no art; the TBD rows keep ESPN\'s default shield and their team-logo class', async () => {
        const off = await scoreboard(league, OFF);
        expect(off).not.toContain('image-fallback');
        expect(off).not.toContain('/assets/img/fallback/');
        // the phone row and the desktop card each draw both placeholders
        expect(off.split(ESPN_DEFAULT).length - 1).toBe(4);
        expect(off).toMatch(/<img width="28" height="28" loading="lazy" decoding="async" alt="" class="team-logo-0" src="https:\/\/a\.espncdn\.com\/combiner\/i\?img=\/i\/teamlogos\/default-team-logo-500\.png/);
        // an override off wins over the flag being on, for a preview viewer too
        const previewOff = await scoreboard(league, { preview: true, ...OFF });
        expect(previewOff).not.toContain('image-fallback');
        expect(previewOff.split(ESPN_DEFAULT).length - 1).toBe(4);
    });

    test('on for every viewer: a visitor and a preview viewer both get the script', async () => {
        expect(await scoreboard(league, {})).toContain('data-flag="image-fallback"');
        expect(await scoreboard(league, { preview: true })).toContain('data-flag="image-fallback"');
    });

    test('on: the only differences are the one script and the TBD logos', async () => {
        const [off, on] = [await scoreboard(league, OFF), await scoreboard(league, {})];
        expect(on.match(new RegExp(SCRIPT, 'g'))).toHaveLength(1);
        expect(on.match(SCRIPT)![0]).toContain(imageFallbackScript(INSTALL));
        expect(on.replace(SCRIPT, '')).not.toContain('default-team-logo');
        expect(on.split(`src="${FALLBACK_SRC.team}"`).length - 1).toBe(4);
        // the art keeps the team-logo class: My Teams finds each game by it (utils/myTeams.ts gamesOnPage)
        expect(on.split('team-logo-0').length - 1).toBe(off.split('team-logo-0').length - 1);
        const games = (html: string) => [...gamesOnPage(new JSDOM(html).window.document).values()].map((ids) => ids.join(','));
        expect(games(on)).toEqual(games(off));
        expect(games(on)).toContain('0,0');
        // put today's markup back and the pages match byte for byte: nothing else moved (no layout shift, same boxes)
        expect(on.replace(SCRIPT, '').replaceAll(`src="${FALLBACK_SRC.team}"`, `src="${ESPN_DEFAULT}"`)).toBe(off);
    });
});

describe('the Footer script', () => {
    test('rendered for every visitor (on), not when overridden off', async () => {
        const { default: Footer } = await import('../src/components/Footer.astro');
        const footer = (locals: Record<string, unknown>) => container.renderToString(Footer, { locals: locals as any });
        expect(await footer({})).toMatch(SCRIPT);
        expect(await footer({ preview: true })).toMatch(SCRIPT);
        expect(await footer(OFF)).not.toContain('image-fallback');
    });
});

describe('NbaHeadshot', () => {
    const shot = async (src: string | null, locals: Record<string, unknown>) => {
        const { default: NbaHeadshot } = await import('../src/components/nba/NbaHeadshot.astro');
        return container.renderToString(NbaHeadshot, { props: { src, name: 'A Player' }, locals: locals as any });
    };
    test('off: ESPN\'s no-photo image and its inline onerror, as today', async () => {
        for (const src of [null, 'https://a.espncdn.com/i/headshots/nba/players/full/1.png']) {
            const html = await shot(src, OFF);
            expect(html).toContain(`onerror="this.onerror=null;this.src='https://a.espncdn.com/combiner/i?img=/i/headshots/nophoto.png&amp;w=150&amp;scale=crop'"`);
            expect(html).not.toContain('data-fallback');
        }
    });
    test('on: the silhouette for a missing photo; the shared listener handles a failed one; same box and alt', async () => {
        const html = await shot(null, {});
        expect(html).toContain(`src="${FALLBACK_SRC.player}" alt="A Player" width="96" height="70"`);
        expect(html).toContain('data-fallback="player"');
        expect(html).not.toContain('onerror');
        expect(await shot('https://a.espncdn.com/i/headshots/nba/players/full/1.png', {})).toContain('data-fallback="player"');
    });
});
