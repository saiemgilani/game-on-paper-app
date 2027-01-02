import { describe, expect, it, vi } from 'vitest';
import { nflUsageRoom } from '../src/features/nflUsageRoom';
import type { SeasonUsageRow } from '../src/utils/seasonTargetTree';

const viewer = { email: 'demo@example.invalid', expires: '2099-01-01', tier: 'plus' as const };
const paid = { preview: true, plus: viewer };
const query = (first = '91,92', second = '93') => new URLSearchParams({ team: '51', season: '2026', first, second });
function row(game: number, player: number | null, targets: number, total: number, epa?: number): SeasonUsageRow {
    return {
        game_id: game, player_id: player, player_name: 'Sample Player', position_group: 'WR',
        targets, team_targets: total, target_epa: epa,
    };
}
const season = [
    row(91, 11, 3, 4, 0.5), row(91, null, 1, 4),
    row(92, 11, 2, 16, -1), row(92, 12, 14, 16),
    row(93, 11, 3, 6), row(93, 12, 3, 6, 1), row(94, 11, 22, 22),
];
const read = () => vi.fn(async () => season);

describe('NFL usage room staging contract', () => {
    it('denies missing preview, disabled Plus, free, admin-only, expired and unknown viewers before reading', async () => {
        const source = read();
        for (const [locals, status] of [
            [{ plus: viewer }, 404],
            [{ ...paid, viewAs: { view: 'plus', menu: 'today', allowed: ['plus'], here: '/', own: false } }, 404],
            [{ ...paid, flagOverrides: { 'gop-plus': false } }, 404],
            [{ preview: true }, 401],
            [{ preview: true, adminPlus: true, adminAuthed: true }, 401],
            [{ ...paid, plus: { ...viewer, email: '' } }, 401],
            [{ ...paid, plus: { ...viewer, expires: '2001-01-01' } }, 401],
            [{ ...paid, plus: { ...viewer, tier: 'other' } }, 401],
        ] as const) {
            const res = await nflUsageRoom(locals as App.Locals, query(), source);
            expect(res.status).toBe(status);
            expect(res.headers.get('cache-control')).toBe('no-store');
            expect(await res.text()).not.toContain('Sample Player');
        }
        expect(source).not.toHaveBeenCalled();
    });

    it.each(['plus', 'analyst', 'pro', 'program', 'agency'] as const)('compares disjoint game sets for %s', async tier => {
        const source = read();
        const res = await nflUsageRoom({ ...paid, plus: { ...viewer, tier } }, query(), source);
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(source).toHaveBeenCalledExactlyOnceWith(2026, '51', 'nfl', true);
        const body = await res.json();
        expect(body.first).toMatchObject({
            teamTargets: 20, unassignedTargets: 1,
            players: [
                { id: '12', gamesWithRows: 1, targets: 14, targetShare: 0.7, targetEpa: null },
                { id: '11', gamesWithRows: 2, targets: 5, targetShare: 0.25, targetEpa: -0.5 },
            ],
        });
        expect(body.second).toMatchObject({
            teamTargets: 6, unassignedTargets: 0,
            players: [{ id: '11', targetShare: 0.5, targetEpa: null }, { id: '12', targetShare: 0.5, targetEpa: 1 }],
        });
        expect(JSON.stringify(body)).not.toContain(viewer.email);
    });

    it('rejects empty, malformed, overlapping, repeated or excessive selections before reading', async () => {
        const source = read();
        const repeated = query();
        repeated.append('team', '52');
        const invalidSeason = query();
        invalidSeason.set('season', '2026.5');
        const invalidTeam = query();
        invalidTeam.set('team', '0');
        for (const q of [query(''), query('91,'), query('91,91'), query('91,93'), query('91', '1.5'),
            query(Array.from({ length: 33 }, (_, i) => String(i + 1)).join(',')), repeated, invalidSeason, invalidTeam]) {
            expect((await nflUsageRoom(paid, q, source)).status).toBe(400);
        }
        expect(source).not.toHaveBeenCalled();
    });

    it('withholds both sets on missing games, duplicate players, conflicting totals and invalid counts', async () => {
        for (const rows of [season.slice(0, 4), [...season, season[0]], [...season, row(93, 9, 0, 7)],
            [...season, row(93, 9, 1, 6)], [...season, row(93, 9, -1, 6)]]) {
            const res = await nflUsageRoom(paid, query(), async () => rows);
            expect(res.status).toBe(422);
            expect(await res.text()).not.toContain('Sample Player');
        }
    });

    it('keeps the same available name and totals regardless of game order', async () => {
        const source = async () => season.map(r => r.game_id === 91 ? { ...r, player_name: null } : r);
        const a = await (await nflUsageRoom(paid, query(), source)).json();
        const b = await (await nflUsageRoom(paid, query('92,91'), source)).json();
        expect(a).toEqual(b);
        expect(a).toMatchObject({ first: { players: [{ name: 'Sample Player' }, { name: 'Sample Player' }] } });
    });

    it('keeps zero opportunities and partial EPA unknown', async () => {
        const res = await nflUsageRoom(paid, query(), async () =>
            [row(91, 1, 1, 1, 1), row(92, 1, 1, 1), row(93, 1, 0, 0)]);
        expect(await res.json()).toMatchObject({
            first: { players: [{ targetEpa: null }] }, second: { players: [{ targetShare: null, targetEpa: null }] },
        });
    });

    it('does not leak errors or silently accept a failed team-season read', async () => {
        for (const source of [async () => null, async () => { throw new Error('upstream details'); }]) {
            const res = await nflUsageRoom(paid, query(), source);
            expect(res.status).toBe(503);
            expect(await res.text()).not.toContain('upstream details');
        }
    });
});
