// Among the league leaders ('bball-player-ranks', ACC-2026-0530) on real careers (fixtures/README.md: league-ranks.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { expect, test } from 'vitest';
import Section from '../src/components/nba/LeagueRanks.astro';
import { boardDepth, leagueRanks, RANK_COLUMNS, RANK_STATS, type RankRow } from '../src/utils/leagueRanks';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/league-ranks.json.gz', import.meta.url))).toString()) as Record<'jokic' | 'hauser' | 'lebron' | 'wnba', RankRow[]>;
const render = async (data: unknown, league: 'nba' | 'wnba' = 'nba') => (await AstroContainer.create()).renderToString(Section, { locals: { league, preview: true } as any,
    props: { data, depth: boardDepth(league), season: 2026, current: 2027, hisSeasons: [2025, 2026], personId: 203999, name: 'Nikola Jokić' } as any });

test('every place in the top 20 is counted once, and nothing outside it', () => {
    expect(Object.keys(F.jokic[0])).toEqual(RANK_COLUMNS);
    const r = leagueRanks(F.jokic, 20)!, byHand = F.jokic.flatMap((s) => RANK_STATS.map((k) => [s[`${k.key}_rank`]!, s[k.key]!])).filter(([rank, v]) => rank <= 20 && v > 0);
    expect(r.places).toBe(byHand.length);
    expect(r.firsts).toBe(byHand.filter(([rank]) => rank === 1).length);
    expect(r.seasons.map((s) => s.season)).toEqual([...r.seasons.map((s) => s.season)].sort((a, b) => b - a));
    const now = r.seasons[0], at = (k: string) => now.cells[r.stats.findIndex((s) => s.key === k)];
    expect(now.season).toBe(2026);
    expect([at('ast'), at('reb'), at('stl')]).toEqual([{ rank: 1, value: 697 }, { rank: 4, value: 836 }, null]); // 28th in steals
});
test('a season with none has no row, a stat with none no column, and none of something is no place', () => {
    const r = leagueRanks(F.lebron, 20)!;
    expect(r.seasons.length).toBeLessThanOrEqual(F.lebron.length);
    for (const s of r.seasons) expect(s.cells.some(Boolean)).toBe(true);
    r.stats.forEach((_, i) => expect(r.seasons.some((s) => s.cells[i])).toBe(true));
    // the WNBA had few triple-doubles: 0 of them was 5th
    expect(F.wnba[0].td3_rank).toBeLessThanOrEqual(10);
    expect(leagueRanks(F.wnba, 10)!.stats.map((s) => s.key)).toEqual(['pts', 'fgm', 'fg3_m', 'ftm', 'min']);
    expect(leagueRanks(F.hauser.map((s) => ({ ...s, fg3_m_rank: 23 })), 10)).toBeNull();
    expect(leagueRanks([], 20)).toBeNull();
});
test('the section: the count, places with their totals, links to the other seasons; none, and a failed read, are said', async () => {
    const r = leagueRanks(F.jokic, 20)!, html = await render(r);
    expect(html).toContain(`Top 20 in the league ${r.places} times, first ${r.firsts} times.`);
    expect(html.match(/data-season="/g)).toHaveLength(r.seasons.length);
    expect(html).toMatch(/title="697 assists"[^>]*>1st</);
    expect(html).toContain('/nba/players/203999?season=2025');
    expect(html).not.toMatch(/>[^<]*(NaN|undefined)/);
    expect(await render(leagueRanks(F.wnba, 10), 'wnba')).toContain('Top 10 in the league 5 times, first 3 times.');
    expect(await render('none')).toContain('not finished a season in the top 20');
    expect(await render(null)).toContain('temporarily unavailable');
});
