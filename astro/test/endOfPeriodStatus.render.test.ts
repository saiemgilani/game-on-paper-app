import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { endedQuarter, footballStatusDetail } from '../src/utils/misc';

// ACC-2026-0385: at the end of regulation of a tied NFL game (HOU at WSH, 401873113, 19-19) ESPN's scoreboard sent
// STATUS_END_PERIOD with period 5 and "End of OT" while its last play was "END QUARTER 4". Between periods the football
// cards and the game header name the quarter the last play ended. Fixture: fixtures/README.md.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/scoreboard-nfl-401873113-end-of-regulation.json', import.meta.url), 'utf-8'));
const event = fixture.events[0];

const status = (name: string, period: number, detail: string, shortDetail = detail) =>
    ({ clock: 0, displayClock: '0:00', period, type: { id: '22', name, state: 'in', completed: false, description: '', detail, shortDetail } });

describe('endedQuarter: the quarter an end-of-period play closes', () => {
    test.each([
        ['END QUARTER 4', 4], ['END QUARTER 1', 1], ['End of 4th Quarter', 4], ['End of 1st Quarter', 1], ['end of 2nd quarter', 2],
    ])('%s -> %s', (text, q) => expect(endedQuarter(text)).toBe(q));
    test.each([
        [undefined], [null], [''], ['END GAME'], ['END QUARTER 5'], ['End of 1st Overtime'], ['P.Mahomes pass short right to END QUARTER 4'],
    ])('%s -> null', (text) => expect(endedQuarter(text as any)).toBeNull());
});

describe('footballStatusDetail', () => {
    test('the bug: end of regulation that ESPN already calls overtime reads the 4th quarter, long and short', () => {
        const s = status('STATUS_END_PERIOD', 5, 'End of OT');
        expect(footballStatusDetail(s, 4)).toBe('End of 4th Quarter');
        expect(footballStatusDetail(s, 4, true)).toBe('End of 4th');
    });
    test('ESPN agreeing with the play, a real overtime break, no play, or any other status: ESPN\'s own words', () => {
        expect(footballStatusDetail(status('STATUS_END_PERIOD', 1, 'End of 1st Quarter', 'End of 1st'), 1, true)).toBe('End of 1st');
        expect(footballStatusDetail(status('STATUS_END_PERIOD', 6, 'End of 2nd OT'), 5)).toBe('End of 2nd OT');
        expect(footballStatusDetail(status('STATUS_END_PERIOD', 5, 'End of OT'), null)).toBe('End of OT');
        expect(footballStatusDetail(status('STATUS_IN_PROGRESS', 5, '10:00 - OT'), 4)).toBe('10:00 - OT');
        expect(footballStatusDetail(status('STATUS_HALFTIME', 2, 'Halftime'), 2)).toBe('Halftime');
    });
});

describe('the NFL scoreboard at the end of regulation (captured event, fixture)', () => {
    let html = '';
    beforeAll(async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        html = await container.renderToString(SchedulePage, {
            props: { title: 'NFL | Game on Paper', season: 2026, week: 15, seasontype: 2, isScoreboard: true, games: [event] },
            request: new Request('https://gameonpaper.com/nfl'),
            locals: { league: 'nfl' } as any,
        });
    }, 60_000);

    test('the fixture is the reported state: ESPN says "End of OT", the last play says "END QUARTER 4"', () => {
        const c = event.competitions[0];
        expect(c.status.type.name).toBe('STATUS_END_PERIOD');
        expect(c.status.type.detail).toBe('End of OT');
        expect(c.situation.lastPlay.text).toBe('END QUARTER 4');
        expect(c.competitors.map((t: any) => t.score)).toEqual(['19', '19']);
    });

    test('the card and the phone row name the 4th quarter, and nothing says "End of OT"', () => {
        expect(html).toContain('Last Play:</strong> END QUARTER 4');
        expect(html).toMatch(/End of 4th Quarter/);
        expect(html).toMatch(/>\s*End of 4th\s*</);
        expect(html).not.toContain('End of OT');
    });
});
