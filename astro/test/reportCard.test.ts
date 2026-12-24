// ACC-2026-0501: the player page's report card behind 'bball-report-card'. On real Data API rows (fixtures/README.md:
// shot-zones.json.gz, shot-profile-ft.json.gz, player-play-types.json.gz, player-impact.json.gz); no read is made here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test } from 'vitest';
import PlayerReportCard from '../src/components/nba/PlayerReportCard.astro';
import { GRADE_CUTS, letterGrade, MIN_PLAY_TYPE_POSS, rankPercentile, reportCard, type ReportCardReads } from '../src/utils/reportCard';
import { playerView } from '../src/utils/shotProfile';
import { playTypesPanel } from '../src/utils/playerPlayTypes';
import { impactPanel, type ImpactPanel } from '../src/utils/playerImpact';
import type { RankSummary } from '../src/nba/data/ranks';

type Row = any; // the Data API's rows
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const SZ = gz('shot-zones') as Record<'nba' | 'wnba' | 'mbbTexas', Row[]>;
const FT = gz('shot-profile-ft') as Record<'nba', Row[]>;
const PT = gz('player-play-types') as Record<string, any>;
const synergy = (who: string): Row[] => PT[who].synergy ?? PT[who];
const porter = playTypesPanel(synergy('porter'))!;
const zubac = playTypesPanel(synergy('zubac'))!;
const rank = (metric: RankSummary['metric'], r: number | null, of: number): RankSummary =>
    ({ metric, label: metric, me: r === null ? null : { person_id: 1, name: 'A', team: 'BKN', value: 0.4, rank: r }, of, top: [] }) as unknown as RankSummary;
const base: ReportCardReads = { ranks: [rank('efgPct', 1, 101), rank('fg3Pct', 51, 101)], fga: 900, fg3a: 400 };
const cell = (pct: number | null) => ({ col: 'x', value: 1, rank: 1, pct });
const panel = (...m: any[]) => ({ measures: m }) as unknown as ImpactPanel;
const labels = (rows: { label: string }[]) => rows.map((r) => r.label);

describe('letters', () => {
    test('each letter starts at its cut, and one step below is the next letter down', () => {
        GRADE_CUTS.forEach(([cut, letter], i) => {
            expect(letterGrade(cut)).toBe(letter);
            expect(letterGrade(cut - 0.01)).toBe(GRADE_CUTS[i + 1]?.[1] ?? 'F');
        });
        expect([letterGrade(100), letterGrade(0)]).toEqual(['A+', 'F']);
    });
    test("a rank's percentile is the producer's own: the zone file's rim FG% rank and percentile agree", () => {
        expect([rankPercentile(1, 20), rankPercentile(20, 20), rankPercentile(1, 1)]).toEqual([100, 0, null]);
        const z = SZ.nba.find((r) => r.rim_fg_pct_pct != null);
        const of = (z.rim_fg_pct_rank - 1) / (1 - z.rim_fg_pct_pct / 100) + 1; // the pool the producer ranked him in
        expect(rankPercentile(z.rim_fg_pct_rank, Math.round(of))).toBeCloseTo(z.rim_fg_pct_pct, 1);
    });
});

describe('the card', () => {
    test('a real NBA player: zones, ranks and play types, each with its own percentile', () => {
        const z = playerView(SZ.nba, FT.nba as any)!;
        const card = reportCard({ ...base, zones: z, playTypes: porter })!;
        const by = Object.fromEntries([...card.offense, ...card.defense].map((s) => [s.key, s]));
        const zone = (k: string) => z.side.zones.find((x) => x.key === k)!;
        for (const k of ['rim', 'mid']) expect(by[k]).toMatchObject({ pct: zone(k).fgPct.pct, sample: zone(k).fga, grade: letterGrade(zone(k).fgPct.pct!) });
        expect(by.efficiency).toMatchObject({ pct: 100, grade: 'A+', sample: 900, unit: 'FGA' });
        expect(by.three).toMatchObject({ pct: 50, grade: 'B-', sample: 400, unit: '3PA' });
        const kept = (rows: typeof porter[0]['offense']) => rows.filter((l) => l.pct !== null && l.poss! >= MIN_PLAY_TYPE_POSS && l.key !== 'Misc');
        expect(card.offense.filter((s) => s.unit === 'poss').map((s) => [s.label, s.pct])).toEqual(kept(porter[0].offense).map((l) => [l.label, l.pct! * 100]));
        expect(card.defense.map((s) => [s.label, s.sample])).toEqual(kept(porter[0].defense).map((l) => [l.label, l.poss]));
        expect(kept(porter[0].offense).length).toBeGreaterThan(0);
        expect(kept(porter[0].offense).length).toBeLessThan(porter[0].offense.length); // the floor drops something real
        for (const s of [...card.offense, ...card.defense]) { expect(s.pct).toBeGreaterThanOrEqual(0); expect(s.pct).toBeLessThanOrEqual(100); }
        expect(card.playTypeTeam).toBeNull();
    });
    test("a traded player's play types are his main team's, and the card names it", () => {
        const card = reportCard({ ranks: [], fga: 0, fg3a: 0, playTypes: zubac })!;
        expect(zubac.length).toBeGreaterThan(1);
        expect(card.playTypeTeam).toBe(zubac[0].team);
        const poss = new Set(zubac[0].offense.map((l) => l.poss));
        for (const s of card.offense) expect(poss.has(s.sample)).toBe(true);
    });
    test('no rank, no letter: attempts below the bar are listed, a skill he never tried is not', () => {
        const card = reportCard({ ranks: [rank('efgPct', 5, 50), rank('fg3Pct', null, 50)], fga: 200, fg3a: 12 })!;
        expect(labels(card.offense)).toEqual(['Shooting efficiency']);
        expect(card.ungraded).toEqual(['3-point shooting']);
        expect(reportCard({ ranks: [rank('efgPct', 5, 50), rank('fg3Pct', null, 50)], fga: 200, fg3a: 0 })!.ungraded).toEqual([]);
    });
    test('impact: the first rating with a shipped percentile, each end on its own; none shipped, listed without a grade', () => {
        const p = panel({ label: 'RAPM', off: cell(null), def: cell(12), net: null }, { label: 'BPM', off: cell(88), def: cell(99), net: null });
        const card = reportCard({ ...base, impact: p })!;
        expect(card.offense[0]).toMatchObject({ label: 'Offensive impact', hover: 'BPM, offense', grade: 'A' });
        expect(card.defense).toMatchObject([{ label: 'Defensive impact', hover: 'RAPM, defense', grade: 'D', sample: null }]);
        const none = reportCard({ ...base, impact: panel({ label: 'RAPM', off: cell(null), def: { ...cell(null), value: null }, net: null }) })!;
        expect(labels(none.offense)).not.toContain('Offensive impact');
        expect(none.ungraded).toEqual(['Offensive impact']); // the defense has no rating at all, so nothing to say
    });
    test('a viewer without Plus (`bpmOnly`) gets BPM and no RAPM, whatever the row carries', () => {
        const row = { ...(gz('player-impact') as Record<string, Row[]>).nba[0], o_rapm_pct: 97, d_rapm_pct: 41, obpm_pct: 12, dbpm_pct: 88 };
        const hovers = (bpmOnly: boolean) => {
            const card = reportCard({ ...base, impact: impactPanel([row], false, false, bpmOnly) })!;
            return [...card.offense, ...card.defense].filter((r) => r.key.startsWith('impact-')).map((r) => [r.hover, r.pct]);
        };
        expect(hovers(true)).toEqual([['BPM, offense', 12], ['BPM, defense', 88]]);
        expect(hovers(false)).toEqual([['RAPM, offense', 97], ['RAPM, defense', 41]]);
    });
    test('a play type run enough but published with no percentile is ungraded, by end; one under the floor is still left out', () => {
        const line = (key: string, poss: number, pct: number | null) => ({ key, label: key, freq: 0.1, poss, ppp: 1, pct });
        const card = reportCard({ ranks: [], fga: 0, fg3a: 0, playTypes: [{ teamId: 1, team: 'A', gp: 50,
            offense: [line('Isolation', 60, 0.8), line('Cut', 60, null), line('Transition', 49, null), line('Misc', 90, null)], defense: [line('Post-up', 60, null)] }] })!;
        expect(card.offense.map((r) => r.key)).toEqual(['off-Isolation']);
        expect(card.ungraded).toEqual(['Cut (offense)', 'Post-up (defense)']);
    });
    test('nothing ranked: no card at all', () => {
        expect(reportCard({ ranks: [rank('efgPct', null, 0)], fga: 20, fg3a: 4, zones: null, playTypes: null, impact: null })).toBeNull();
    });
});

describe('the section', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create(); });
    const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
    const render = async (card: any, league = 'nba', season = 2026) => (await container.renderToString(PlayerReportCard, { props: { card, season, name: 'Him' }, locals: { league } as any })).replaceAll(ROOT, '');
    test('one row a skill, shaded by percentile, the floor and the ungraded skills said once', async () => {
        const card = reportCard({ ...base, zones: playerView(SZ.nba, FT.nba as any), playTypes: porter, fg3a: 400, ranks: [rank('efgPct', 1, 101), rank('fg3Pct', null, 101)] })!;
        const html = await render(card);
        expect(html.match(/data-skill="/g)).toHaveLength(card.offense.length + card.defense.length);
        expect(html).toMatch(/hulk-bg-level-9[^>]*>A\+</);
        expect(html).toContain('id="report-card-offense"');
        expect(html).toContain('id="report-card-defense"');
        expect(html).toContain('No grade without a league percentile: 3-point shooting.');
        expect(html).toContain('Play types need 50 possessions.');
        expect(html).not.toMatch(/undefined|NaN/);
    });
    test('every play type under the floor: none is listed, and the floor is still said', async () => {
        const low = porter.map((t) => ({ ...t, offense: t.offense.map((l) => ({ ...l, poss: MIN_PLAY_TYPE_POSS - 1 })), defense: [] }));
        const card = reportCard({ ...base, playTypes: low })!;
        expect(card.offense.some((s) => s.unit === 'poss')).toBe(false);
        expect(await render(card)).toContain('Play types need 50 possessions.');
    });
    test('a league without play types says nothing about them, and an empty end is left out', async () => {
        const html = await render(reportCard({ ...base, zones: playerView(SZ.wnba, null) }), 'wnba', 2025);
        expect(html).not.toContain('Play types need');
        expect(html).not.toContain('id="report-card-defense"');
    });
});
