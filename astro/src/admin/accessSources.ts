import { env } from 'cloudflare:workers';
import { teamById } from '../nba/data/teams';
import { readCapFile } from '../resources/nbaCap';
import { PRO_MBB_SEASON } from '../resources/pro';
import { readDeadline } from '../utils/readDeadline';
import { sheetFor, unknownAdminFields } from '../utils/nbaCap';

// The same four examples as /admin/access. No caller-selected keys or account reads.
// Presence alone cannot prove that a paid page renders or that a user has access.
type StoreState = 'unconfigured' | 'absent' | 'present' | 'empty' | 'unavailable';
async function objectStatus(key: string): Promise<StoreState> {
    try {
        if (!env.PRO_BUCKET) return 'unconfigured';
        const object = await readDeadline(env.PRO_BUCKET.head(key), 3000, () => new Error('Report check timed out'));
        if (!object) return 'absent';
        return object.size > 0 ? 'present' : 'empty';
    } catch {
        return 'unavailable';
    }
}

async function mbb(rest: string) {
    // proMbbObject also tries last season until this season's reports are published.
    const [current, previous] = await Promise.all([PRO_MBB_SEASON, PRO_MBB_SEASON - 1]
        .map(year => objectStatus(`pro/mbb/${year}/${rest}`)));
    return { current, previous };
}

async function capStatus(): Promise<StoreState | 'unsupported'> {
    try {
        const read = await readCapFile();
        if (!read.ok) return read.reason;
        if (unknownAdminFields(read.file).length) return 'unsupported';
        const team = teamById(1610612751);
        return team && sheetFor(read.file, team.espn_id, team.tricode) ? 'present' : 'absent';
    } catch {
        return 'unavailable';
    }
}

// No raw object, customer identifier or exception crosses this boundary.
export async function accessSources() {
    const [netsCap, odds, player, roster] = await Promise.all([
        capStatus(), objectStatus('pro/odds/odds.json'), mbb('players/5044426.json'), mbb('rosters/97.json'),
    ]);
    return { netsCap, odds, mbb: { season: PRO_MBB_SEASON, player, roster } };
}

type State = Awaited<ReturnType<typeof objectStatus>> | Awaited<ReturnType<typeof capStatus>>;
const labels: Record<State, string> = {
    present: 'Present', absent: 'Missing', unconfigured: 'Not configured',
    unsupported: 'Unknown private fields', unavailable: 'Read failed', empty: 'Empty',
};

export function sourceRows(result: Awaited<ReturnType<typeof accessSources>>) {
    const { netsCap, odds, mbb } = result;
    return [
        { name: 'Brooklyn cap sheet', status: labels[netsCap] },
        { name: 'Odds report', status: labels[odds] },
        ...([['MBB player', mbb.player], ['MBB roster', mbb.roster]] as const).flatMap(([name, report]) => [
            { name: name + ' · ' + mbb.season, status: labels[report.current] },
            { name: name + ' · ' + (mbb.season - 1), status: labels[report.previous] },
        ]),
    ];
}
