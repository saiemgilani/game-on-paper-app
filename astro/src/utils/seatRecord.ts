// Who holds a Program or Agency seat, under which contract (ACC-2026-0175 gap G-S, owner 2026-12-07: honor system, no
// limit). A seat is one address's entitlement row on a seat tier; its `contract` is typed on the admin's Pro entitlements
// form. So there is nothing to keep in step: a seat that is removed, moved to another address or deleted with its account
// leaves the record with its row. Read by the admin Customers tab, the owner's.
import { entitlementParts, isProTier, PRO_ADDONS, seatContract, seatKey, seatLabel, SEAT_TIERS, storedExpiryTime, type ProAddon } from './entitlements';

export interface Seat {
    email: string;
    /** program | agency */
    tier: string;
    /** the school or agency the row names ('' when none was typed) */
    team: string;
    /** '' when none was typed */
    contract: string;
    /** Active, recognized add-ons in catalog order. Older listings lack this field. */
    addons?: ProAddon[];
    expires: string | null;
    /** false: the seat's access has ended and its row is still stored */
    live: boolean;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** The seats among these stored rows, by contract (those with none recorded last), then school or agency, then address. */
export function seatsOf(rows: { email: string; raw: unknown }[], now = Date.now()): Seat[] {
    return rows.flatMap(({ email, raw }): Seat[] => {
        const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        if (!isProTier(r.tier) || !SEAT_TIERS.includes(r.tier)) return [];
        const pro = entitlementParts(r, now).pro;
        const addons = PRO_ADDONS.filter(addon => pro?.addons?.includes(addon));
        return [{ email, addons, tier: r.tier, team: seatLabel(text(r.team)), contract: seatContract(r.tier, r.contract) ?? '', expires: Number.isFinite(storedExpiryTime(r.expires)) ? text(r.expires) : null, live: pro !== null }];
    }).sort((a, b) => Number(!a.contract) - Number(!b.contract) || seatKey(a.contract).localeCompare(seatKey(b.contract))
        || seatKey(a.team).localeCompare(seatKey(b.team)) || a.email.localeCompare(b.email));
}

/** The record in a sentence: how many seats each contract has now. No limit is implied or checked. */
export function seatNote(seats: Seat[]): string {
    if (!seats.length) return '';
    const byContract = new Map<string, { name: string; n: number; missingTeam: number; tiers: Set<string>; teams: Set<string>; addons: Set<string>; dates: Set<string> }>();
    for (const s of seats) {
        const key = seatKey(s.contract);
        const c = byContract.get(key) ?? { name: s.contract.trim(), n: 0, missingTeam: 0, tiers: new Set<string>(), teams: new Set<string>(), addons: new Set<string>(), dates: new Set<string>() };
        if (s.live) {
            // Expired and unnamed seats can sort before the active organization.
            const team = seatKey(s.team);
            if (c.n === 0 || (team && !c.teams.size)) c.name = s.contract.trim();
            c.n++;
            c.tiers.add(s.tier);
            if (s.addons) c.addons.add(s.addons.join(','));
            if (team) c.teams.add(team);
            else c.missingTeam++;
            // Compare the same UTC dates the owner sees in the table.
            if (s.expires && Number.isFinite(Date.parse(s.expires))) c.dates.add(new Date(s.expires).toISOString().slice(0, 10));
        }
        byContract.set(key, c);
    }
    const none = byContract.get('');
    byContract.delete('');
    // Flag scope differences for the owner. A shared name alone cannot
    // tell us whether these are distinct agreements or legitimate exceptions.
    const review = [...byContract.values()].filter(c => c.tiers.size > 1 || c.teams.size > 1);
    const unnamed = [...byContract.values()].filter(c => c.n && !c.teams.size);
    const partial = [...byContract.values()].filter(c => c.missingTeam && c.teams.size);
    const differing = [...byContract.values()].filter(c => c.addons.size > 1);
    const expiring = [...byContract.values()].filter(c => c.dates.size > 1);
    const live = seats.filter(s => s.live).length;
    const unknown = seats.filter(s => !s.live && (!s.expires || !Number.isFinite(Date.parse(s.expires)))).length;
    const ended = seats.length - live - unknown;
    return [
        [
            `${live} ${live === 1 ? 'seat' : 'seats'} held now`,
            ended ? `${ended} ended` : '',
            unknown ? `${unknown} with unknown end ${unknown === 1 ? 'date' : 'dates'}` : '',
        ].filter(Boolean).join(', ') + '.',
        byContract.size ? `By contract: ${[...byContract.values()].map((c) => `${c.name} (${c.n})`).join(', ')}.` : '',
        review.length ? 'Check active seats with different tiers or organizations under the same contract (' + review.map(c => c.name).join(', ') + ').' : '',
        unnamed.length ? 'No organization is recorded for any active seat on ' + unnamed.map(c => c.name).join(', ') + '.' : '',
        partial.length ? 'Missing organization on some active seats for ' + partial.map(c => c.name + ' (' + c.missingTeam + ' of ' + c.n + ')').join(', ') + '.' : '',
        differing.length ? 'Check active seats with different add-ons under the same contract (' + differing.map(c => c.name).join(', ') + ').' : '',
        expiring.length ? 'Check active seats with different end dates under the same contract (' + expiring.map(c => c.name).join(', ') + ').' : '',
        none?.n ? `${none.n} ${none.n === 1 ? 'has' : 'have'} no contract recorded: save the seat again under Overview with one, and with its team and add-ons.` : '',
    ].filter(Boolean).join(' ');
}
