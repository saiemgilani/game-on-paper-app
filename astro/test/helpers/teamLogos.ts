import { expect } from 'vitest';
import { teamLogoSrc } from '../../src/utils/league';

const resized = (src: string, size: string) => src.startsWith('/') ? src
    : `https://a.espncdn.com/combiner/i?img=${new URL(src).pathname}&amp;${size}`;

/** Check both sources per team. Site-hosted college artwork must bypass ESPN's resizer. */
export function expectCompactTeamLogos(html: string, league: 'cfb' | 'nfl' | 'nba', count: number) {
    const pictures = [...html.matchAll(/<picture class="team-logo-(\d+)">([\s\S]*?)<\/picture>/g)];
    expect(pictures).toHaveLength(count);
    for (const [, id, body] of pictures) {
        const light = teamLogoSrc(league, id, false);
        const dark = teamLogoSrc(league, id, true);
        expect(body).toContain(`src="${resized(light, 'w=120&amp;h=120')}"`);
        expect(body).toContain(`<source media="(prefers-color-scheme: dark)" srcset="${resized(dark, 'h=120&amp;w=120')}"`);
    }
}
