/**
 * Staging only. No public route or default source. A caller must supply trusted
 * middleware locals and the team-season reader (synthetic in rehearsals).
 * Two disjoint lists of game IDs cut the same NFL adv_player_usage snapshot.
 */
import type { retrieveTeamSeasonUsage } from '../resources/sdv';
import type { SeasonUsageRow } from '../utils/seasonTargetTree';
import { isSimulated } from '../utils/viewAs';
import { isFeatureEnabled } from '../utils/features';
import { activeStoredEntitlement, hasPlus } from '../utils/pro';
import { plusOk, plusRefused, plusRequired } from '../utils/plusApi';

const gameId = /^[1-9]\d{0,11}$/;
const count = (value: number | null): value is number =>
    value !== null && Number.isSafeInteger(value) && value >= 0 && value <= 1000;

function splitIds(raw: string | null): string[] | null {
    if (!raw || raw.length > 416) return null;
    const ids = raw.split(',');
    return ids.length <= 32 && ids.every(id => gameId.test(id)) ? ids.sort((a, b) => Number(a) - Number(b)) : null;
}

interface Receiver {
    id: string;
    name: string | null;
    gamesWithRows: number;
    targets: number;
    targetEpa: number | null;
}

/** Use stable IDs for player comparisons. Unattributed targets stay in the denominator. */
function summarize(rows: SeasonUsageRow[], games: string[]) {
    const players = new Map<string, Receiver>();
    let teamTargets = 0;
    let assigned = 0;
    for (const game of games) {
        const kept = rows.filter(row => String(row.game_id) === game);
        const total = kept[0]?.team_targets;
        if (!count(total)) return null;
        const seen = new Set<string>();
        let observed = 0;
        for (const row of kept) {
            if (row.team_targets !== total || !count(row.targets)) return null;
            observed += row.targets;
            if (observed > total) return null;
            if (row.player_id == null) continue;
            if (typeof row.player_id !== 'string' && !Number.isSafeInteger(row.player_id)) return null;
            if (row.player_name != null && typeof row.player_name !== 'string') return null;
            const id = String(row.player_id).trim();
            if (!id || seen.has(id)) return null;
            seen.add(id);
            const player: Receiver = players.get(id) ?? {
                id, name: null, targets: 0, gamesWithRows: 0, targetEpa: 0,
            };
            // Stable game order makes both name selection and EPA sums independent of query order.
            player.name ??= row.player_name?.trim() || null;
            player.gamesWithRows++;
            player.targets += row.targets;
            assigned += row.targets;
            if (row.targets && player.targetEpa !== null) {
                player.targetEpa = typeof row.target_epa === 'number' && Number.isFinite(row.target_epa)
                    ? player.targetEpa + row.target_epa : null;
            }
            players.set(id, player);
        }
        teamTargets += total;
    }
    return {
        games, teamTargets, unassignedTargets: teamTargets - assigned,
        players: [...players.values()]
            .sort((a, b) => b.targets - a.targets || a.id.localeCompare(b.id))
            .map(player => ({
                ...player,
                targetShare: teamTargets ? player.targets / teamTargets : null,
                targetEpa: player.targets ? player.targetEpa : null,
            })),
    };
}

export async function nflUsageRoom(
    locals: Pick<App.Locals, 'preview' | 'viewAs' | 'flagOverrides' | 'plus'>,
    query: URLSearchParams,
    read: typeof retrieveTeamSeasonUsage,
): Promise<Response> {
    if (locals.preview !== true || isSimulated(locals) || !isFeatureEnabled('gop-plus', locals)) return plusRefused(404, 'not found');
    if (typeof locals.plus?.email !== 'string' || !locals.plus.email.trim()
        || !hasPlus(activeStoredEntitlement(locals.plus))) return plusRequired();
    const team = query.get('team');
    const season = query.get('season');
    const first = splitIds(query.get('first'));
    const second = splitIds(query.get('second'));
    if (!team || !/^[1-9]\d{0,5}$/.test(team) || !season || !/^20\d\d$/.test(season)
        || !first || !second || [...query].length !== 4
        || new Set([...first, ...second]).size !== first.length + second.length) {
        return plusRefused(400, 'choose two distinct sets of games');
    }
    try {
        const rows = await read(Number(season), team, 'nfl', true);
        if (!rows) return plusRefused(503, 'usage unavailable');
        const a = summarize(rows, first);
        const b = summarize(rows, second);
        if (!a || !b) return plusRefused(422, 'incomplete usage for selected games');
        return plusOk({ team, season: Number(season), first: a, second: b });
    } catch {
        return plusRefused(503, 'usage unavailable');
    }
}
