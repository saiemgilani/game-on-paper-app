// The Fourth Down Decisions panel when every fourth down is a near-tie ('decision-near-ties'): a decided game (the
// #540 evidence run's MICH 0 @ OSU 45 had 8 and 6, none a decision). A row with no decision shows a dash for Agreed
// and WP Lost, not a 0 that reads as "agreed with nothing", and a sentence says why.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, test } from 'vitest';
import DecisionSummary from '../src/components/game/metrics/DecisionSummary.astro';

const teams = [
    { id: '130', abbreviation: 'MICH', displayName: 'Michigan Wolverines', location: 'Michigan' },
    { id: '194', abbreviation: 'OSU', displayName: 'Ohio State Buckeyes', location: 'Ohio State' },
] as any;
const row = (decisions: number, agreed: number, wpLost: number, nearTies: number) => ({ decisions, agreed, wpLost, nearTies }) as any;
const render = async (rows: any[], nearTieWpPoints?: number) =>
    (await AstroContainer.create()).renderToString(DecisionSummary, { props: { rows, teams, season: 2026, nearTieWpPoints }, locals: { league: 'cfb' } as any });
const cells = (html: string) => [...html.matchAll(/<td class="numeral text-center(?: text-muted)?"[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);

describe('Fourth Down Decisions, every fourth down a near-tie', () => {
    test('a dash for Agreed and WP Lost, the near-ties counted, and the sentence', async () => {
        const html = await render([row(0, 0, 0, 8), row(0, 0, 0, 6)], 1);
        expect(cells(html)).toEqual(['0', '—', '—', '8', '0', '—', '—', '6']);
        expect(html).toContain('id="decision-summary-all-near-ties"');
        expect(html).toContain('no option was 1% WP better than the next');
    });
    test('one side with decisions: its numbers stand, the other side dashes, no sentence', async () => {
        const html = await render([row(3, 2, 0.041, 1), row(0, 0, 0, 4)], 1);
        expect(cells(html)).toEqual(['3', '2', '4.1%', '1', '0', '—', '—', '4']);
        expect(html).not.toContain('decision-summary-all-near-ties');
    });
    test('without the near-tie option a 0 stays a 0 (the panel as before)', async () => {
        const html = await render([row(0, 0, 0, 0), row(2, 2, 0, 0)]);
        expect(cells(html)).toEqual(['0', '0', '0.0%', '2', '2', '0.0%']);
        expect(html).not.toContain('decision-summary-all-near-ties');
    });
});
