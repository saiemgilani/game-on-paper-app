// Among the league leaders ('bball-player-ranks', ACC-2026-0530) on real careers (fixtures/README.md: league-ranks.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { expect, test } from 'vitest';
import Section from '../src/components/nba/LeagueRanks.astro';
import College from '../src/components/nba/CollegeRanks.astro';
import { boardDepth, COLLEGE_RANK_COLUMNS, collegeRanks, leagueRanks, RANK_COLUMNS, RANK_STATS, type RankRow } from '../src/utils/leagueRanks';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/league-ranks.json.gz', import.meta.url))).toString()) as Record<'jokic' | 'hauser' | 'lebron' | 'wnba', RankRow[]>;
const render = async (data: unknown, league: 'nba' | 'wnba' = 'nba') => (await AstroContainer.create()).renderToString(Section, { locals: { league, preview: true } as any,
    props: { data, depth: boardDepth(league), season: 2026, current: 2027, hisSeasons: [2025, 2026], personId: 203999, name: 'Nikola Jokić' } as any });

test('every place in the top 20 is counted once, and nothing outside it', () => {
    expect(Object.keys(F.jokic[0])).toEqual(RANK_COLUMNS);
    const r = leagueRanks(F.jokic, 20)!, byHand = F.jokic.flatMap((s) => RANK_STATS.map((k) => [s[`${k.key}_rank`]!, s[k.key]!])).filter(([rank, v]) => Number(rank) <= 20 && Number(v) > 0);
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

// College ('bball-college-ranks', fixtures/README.md: college-ranks.json.gz).
const C = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/college-ranks.json.gz', import.meta.url))).toString()) as Record<'edey' | 'clark' | 'bench' | 'independent', RankRow[]>;
test('college: the top 50 of Division I and the top 5 of the conference, each counted on its own', () => {
    expect(Object.keys(C.edey[0])).toEqual(COLLEGE_RANK_COLUMNS);
    for (const rows of [C.edey, C.clark]) {
        const r = collegeRanks(rows)!;
        for (const [board, suffix, depth] of [[r.nation, 'rank', 50], [r.conference, 'conf_rank', 5]] as const) {
            const byHand = rows.flatMap((s) => RANK_STATS.map((k) => [s[`${k.key}_${suffix}`], s[k.key]])).filter(([rank, v]) => rank !== null && Number(rank) <= depth && Number(v) > 0);
            expect(board!.places).toBe(byHand.length);
            expect(board!.firsts).toBe(byHand.filter(([rank]) => rank === 1).length);
        }
    }
    const { nation } = collegeRanks(C.edey)!, at = (season: number, k: string) => nation!.seasons.find((s) => s.season === season)?.cells[nation!.stats.findIndex((s) => s.key === k)];
    expect([at(2024, 'pts'), at(2023, 'pts'), at(2022, 'pts')]).toEqual([{ rank: 1, value: 983 }, { rank: 4, value: 757 }, null]); // 117th as a sophomore
    expect(at(2021, 'pts')).toBeUndefined(); // no top-50 place in any stat that season
    expect(collegeRanks(C.bench)).toBeNull();
});
test('college: a season among the independents has no conference place', () => {
    const alone = C.independent.filter((r) => r.conference_id === 'mbb:independents');
    expect(alone.map((r) => [r.season, r.pts_rank, r.pts_conf_rank])).toEqual([[2023, 184, 1], [2024, 99, 1]]); // Wesley Cardet Jr.'s Chicago State: first of its own 12 players
    const r = collegeRanks(C.independent)!;
    expect(r.nation!.seasons.map((s) => s.season)).toEqual([2023]); // 33rd in free throws stays
    expect(r.nation).toEqual(leagueRanks(C.independent, 50));
    expect(r.conference).toBeNull();
});
test('college: both tables with their counts, one alone, none, and a failed read', async () => {
    const draw = async (data: unknown, league: 'mbb' | 'wbb' = 'mbb') => (await AstroContainer.create()).renderToString(College, { locals: { league, preview: true } as any,
        props: { data, season: 2024, current: 2027, hisSeasons: [2023, 2024], personId: 4600663, name: 'Zach Edey' } as any });
    const r = collegeRanks(C.edey)!, html = await draw(r);
    expect(html).toContain(`Top 50 in Division I ${r.nation!.places} times, first ${r.nation!.firsts} times.`);
    expect(html).toContain(`Top 5 in the conference ${r.conference!.places} times, first ${r.conference!.firsts} times.`);
    expect(html).toMatch(/title="983 points"[^>]*>1st</);
    expect(html).toContain('/mbb/players/4600663?season=2023');
    expect(html).not.toMatch(/>[^<]*(NaN|undefined)/);
    const one = await draw({ nation: null, conference: r.conference });
    expect(one).not.toContain('college-ranks-nation'); expect(one).toContain('college-ranks-conference');
    expect(await draw(collegeRanks(C.clark), 'wbb')).toContain('/wbb/players/4600663?season=2023');
    expect(await draw('none')).toContain('has not finished a season since 2004-05 in the top 50 of Division I, or the top 5 of a conference');
    expect(await draw(null)).toContain('temporarily unavailable');
});
