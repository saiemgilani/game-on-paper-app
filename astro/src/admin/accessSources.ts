import { env } from 'cloudflare:workers';
import { LAST_KNOWN_SEASON } from '../nba/seasonRange';
import { teamById } from '../nba/data/teams';
import { inspectCapFile } from '../resources/nbaCap';
import { retrieveNflPlayerProps } from '../resources/playerProps';
import { InvalidPayload, SDVRequestError } from '../resources/sdv/response';
import { NFL_PROP_STATS } from '../utils/playerProps';
import { nflSample } from './accessPolicy';
import { PRO_MBB_SEASON } from '../resources/pro';
import { readDeadline } from '../utils/readDeadline';
import { sheetFor, stripAdminOnly, unknownAdminFields } from '../utils/nbaCap';
import { capValueAllowed } from '../utils/nbaCapValue';

// The same fixed examples as /admin/access. No caller-selected keys or account reads.
// Presence alone cannot prove that a paid page renders or that a user has access.
type StoreState = 'unconfigured' | 'absent' | 'present' | 'empty' | 'unavailable';
async function objectStatus(key: string): Promise<StoreState> {
    try {
        if (!env.PRO_BUCKET) return 'unconfigured';
        const object = await readDeadline(env.PRO_BUCKET.head(key), 3000, () => new Error('Report check timed out'));
        if (!object) return 'absent';
        if (!Number.isSafeInteger(object.size) || object.size < 0 || (object.key !== undefined && object.key !== key))
            return 'unavailable';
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

type Failure = NonNullable<Awaited<ReturnType<typeof inspectCapFile>>['failure']>;
type CapStatus = {
    capFailure?: Failure;
    netsCap: StoreState | 'unsupported' | 'stale';
    capDigest?: 'matched' | 'unverified';
    netsSeason?: 'current' | 'different' | 'missing';
    netsValue?: 'eligible' | 'ineligible';
};

async function capStatus(): Promise<CapStatus> {
    try {
        const read = await inspectCapFile();
        const detail = read.failure ? { capFailure: read.failure } : {};
        if (!read.ok) return { ...detail, netsCap: read.reason };
        if (unknownAdminFields(read.file).length) return { ...detail, netsCap: 'unsupported' };
        const team = teamById(1610612751);
        const sheet = team && sheetFor(read.file, team.espn_id, team.tricode);
        if (!sheet) return { ...detail, netsCap: 'absent' };
        // This is the subscriber's input after redaction, never the owner's
        // unfiltered copy. Do not fetch WAR or claim the column rendered.
        const shown = stripAdminOnly(sheet, read.file.admin_only_fields);
        return {
            ...detail, netsCap: read.stale ? 'stale' : 'present',
            capDigest: read.digestVerified ? 'matched' : 'unverified',
            netsSeason: sheet.season !== LAST_KNOWN_SEASON ? 'different'
                : sheet.team.by_season?.some(row => row.season === sheet.season) ? 'current' : 'missing',
            netsValue: capValueAllowed(shown) ? 'eligible' : 'ineligible',
        };
    } catch {
        return { netsCap: 'unavailable' };
    }
}

// Reuse the panel's timeout, cache and strict game/season/schema checks. Book counts
// cannot establish publisher identity, source timestamps or a consensus close.
type PropsState = 'empty' | 'unmapped' | 'invalid' | 'multiple' | 'unconfirmed' | 'not-found' | 'denied' | 'unavailable';
async function nflPropsStatus(): Promise<PropsState> {
    const { season, game, away, home } = nflSample;
    try {
        const rows = await retrieveNflPlayerProps(season, game);
        if (!rows.length) return 'empty';
        const seen = new Set<string>();
        const teams = new Map<number, number>();
        for (const row of rows) {
            if (!row.athlete_id || !row.player_name.trim() || (row.team_id !== away && row.team_id !== home))
                return 'unmapped';
            if (teams.has(row.athlete_id) && teams.get(row.athlete_id) !== row.team_id) return 'unmapped';
            teams.set(row.athlete_id, row.team_id);
            const key = `${row.athlete_id}:${row.stat}`;
            if (row.line === null || seen.has(key) || !NFL_PROP_STATS.some(s => s.stat === row.stat)) return 'invalid';
            seen.add(key);
        }
        return rows.every(row => (row.n_books ?? 0) >= 2) ? 'multiple' : 'unconfirmed';
    } catch (error) {
        if (error instanceof InvalidPayload) return 'invalid';
        if (error instanceof SDVRequestError) {
            if (error.status === 404) return 'not-found';
            if (error.status === 401 || error.status === 403) return 'denied';
        }
        return 'unavailable';
    }
}

// No raw object, customer identifier or exception crosses this boundary.
export async function accessSources() {
    const [cap, odds, player, roster, nflProps] = await Promise.all([
        capStatus(), objectStatus('pro/odds/odds.json'), mbb('players/5044426.json'), mbb('rosters/97.json'),
        nflPropsStatus(),
    ]);
    return { ...cap, odds, nflProps, mbb: { season: PRO_MBB_SEASON, player, roster } };
}

type State = NonNullable<CapStatus[keyof CapStatus]> | PropsState;
const labels: Record<State, string> = {
    'release-denied': 'Release request denied', 'release-limited': 'Release rate limit reached',
    'release-not-found': 'Check release tag and visibility (404)',
    'release-read': 'Check release access and availability', 'asset-lookup': 'Check the release asset listing',
    'asset-read': 'Check the asset download', 'invalid-file': 'Check file format and required fields',
    matched: 'Release digest matched', unverified: 'No verified release digest',
    current: 'Season row present', different: 'Report covers a different base season', missing: 'Season row missing',
    eligible: 'Inputs available after redaction', ineligible: 'Required inputs missing after redaction',
    present: 'Present', absent: 'Missing', unconfigured: 'Not configured',
    stale: 'Fallback copy', 'not-found': 'Not found (404)', denied: 'Access denied', invalid: 'Invalid lines',
    unmapped: 'Check player IDs', multiple: 'Multiple books reported', unconfirmed: 'Multiple books unconfirmed',
    unsupported: 'Unknown private fields', unavailable: 'Read failed', empty: 'Empty',
};

export function sourceRows(result: Awaited<ReturnType<typeof accessSources>>) {
    const { netsCap, odds, nflProps, mbb } = result;
    return [
        { name: 'Brooklyn cap sheet', status: labels[netsCap] },
        ...(result.capFailure ? [{ name: 'Cap sheet refresh', status: labels[result.capFailure] }] : []),
        ...(result.capDigest ? [{ name: 'Cap file · served copy', status: labels[result.capDigest] }] : []),
        ...(result.netsSeason ? [{ name: 'Brooklyn · season ending ' + LAST_KNOWN_SEASON, status: labels[result.netsSeason] }] : []),
        ...(result.netsValue ? [{ name: 'Brooklyn cap value · subscriber inputs', status: labels[result.netsValue] }] : []),
        { name: 'Odds report', status: labels[odds] },
        { name: `NFL props · ${nflSample.game}`, status: labels[nflProps] },
        ...([['MBB player', mbb.player], ['MBB roster', mbb.roster]] as const).flatMap(([name, report]) => [
            { name: name + ' · ' + mbb.season, status: labels[report.current] },
            { name: name + ' · ' + (mbb.season - 1), status: labels[report.previous] },
        ]),
    ];
}
