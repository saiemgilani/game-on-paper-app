// All meetings of two teams ('bball-series-history', ACC-2026-0524): Boston and New York, Duke and North Carolina, every game in the public ESPN schedule
// files from 2001-02 to 2026-27 (fixtures/README.md: series-history.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, test } from 'vitest';
import { teamByEspnId } from '../src/nba/data/teams';
import { seriesHistory } from '../src/utils/seriesHistory';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/series-history.json.gz', import.meta.url))).toString());
const BOS = 2, NYK = 18, DUKE = 150, UNC = 153;

describe('the history', () => {
    test('each game once, newest first; unplayed games are left out, and the two sides mirror each other', () => {
        const a = seriesHistory(F.nba, BOS)!, b = seriesHistory([...F.nba, ...F.nba], NYK)!;
        expect(a.meetings).toHaveLength(F.nba.filter((r: any) => r.status_type_completed === 'true').length);
        for (let i = 1; i < a.meetings.length; i++) expect(a.meetings[i - 1].date >= a.meetings[i].date).toBe(true);
        expect([b.wins, b.losses, b.split.home, b.streak.first, b.streak.games]).toEqual([a.losses, a.wins, [a.split.away[1], a.split.away[0]], !a.streak.first, a.streak.games]);
        expect(b.margin).toBeCloseTo(-a.margin, 9);
        expect(a.wins + a.losses).toBe(a.split.home[0] + a.split.home[1] + a.split.away[0] + a.split.away[1]);
        expect(b.biggest.id).toBe(a.biggest.id);
    });
    test('a neutral court is neither team\'s, and the Final Four meeting is the postseason', () => {
        const h = seriesHistory(F.mbb, DUKE)!;
        expect(h.split.neutral[0] + h.split.neutral[1]).toBe(6);
        const [final4] = h.meetings.filter((m) => m.postseason);
        expect(final4).toMatchObject({ date: '2022-04-02', where: 'neutral', points: [77, 81] });
        expect(seriesHistory([], DUKE)).toBeNull();
        expect(seriesHistory(F.mbb.map((r: any) => ({ ...r, season_type: 1 })), UNC)).toBeNull();
    });
});

test('the section: the record, ten games in view and the rest folded; a failed read and no meeting each say so', async () => {
    const container = await AstroContainer.create();
    const { default: SeriesHistory } = await import('../src/components/nba/SeriesHistory.astro');
    const teams = [teamByEspnId(BOS)!, teamByEspnId(NYK)!], h = seriesHistory(F.nba, BOS)!;
    const render = (data: unknown) => container.renderToString(SeriesHistory, { props: { data, teams } as any, locals: { league: 'nba' } as any });
    const html = await render(h);
    expect(html.match(/data-meeting="/g)).toHaveLength(h.meetings.length);
    expect(html.slice(0, html.indexOf('<details')).match(/data-meeting="/g)).toHaveLength(10);
    expect(html).toContain('since 2001-02');
    expect(html).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
    expect(await render(null)).toContain('temporarily unavailable');
    expect(await render('none')).toContain('No games between them');
});
