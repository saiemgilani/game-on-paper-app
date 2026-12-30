// Merge-safe writes to the one shared entitlement row, `pro:ent:<email>` (Plus and Pro share it).
// Every writer goes through here: the /admin form and the Stripe webhook. Pure; storage is
// resources/pro.ts updateEntitlement.
//
// A row holds up to two live parts:
//   Pro   {tier: analyst|pro|program|agency, expires, team?, contract?, addons?, sub?}
//   Plus  {tier: 'plus', expires, sub?}, or, while a Pro tier holds the row, `plusExpires` / `plusSub`
// so paid Plus outlives a Pro tier that ends first. `sub` is the Stripe subscription that paid for the
// part; a Stripe event only ever ends the part its own subscription paid for (never a hand-made grant).
//
// Rules (lane G4): a Plus grant never replaces a Pro tier; a Pro grant keeps the paid Plus end date;
// with `extend` (a renewal) an expiry only moves forward. A grant sets the part's `sub` to its own: an
// admin save (no `sub`) makes the part hand-made, so no Stripe event ends it; a Stripe grant takes a part
// over only once it pays past the part's date, and never replaces a higher tier paid some other way. Only
// the expiry is ordered: the webhook passes the current state of every subscription the address has, never
// an event's own change, so a late event can't switch a tier back.

export const PRO_TIERS = ['analyst', 'pro', 'program', 'agency'] as const;
export type ProTier = typeof PRO_TIERS[number];
/** Bought on top of a tier (spec §3): the Portal Board add-on, Coach Dossiers. */
export const PRO_ADDONS = ['portal', 'dossier'] as const;
export type ProAddon = typeof PRO_ADDONS[number];
/** Game on Paper Plus ('gop-plus'): every Pro tier includes it; `plus` alone opens nothing under /pro. */
export const PLUS_TIER = 'plus';
export const ENTITLEMENT_TIERS = [...PRO_TIERS, PLUS_TIER] as const;
export type EntitlementTier = typeof ENTITLEMENT_TIERS[number];

export function isProTier(t: unknown): t is ProTier {
    return typeof t === 'string' && (PRO_TIERS as readonly string[]).includes(t);
}

/** The tiers sold as seats: one address per seat, under one contract (`contract`, for the admin's own record only; no limit). */
export const SEAT_TIERS: readonly ProTier[] = ['program', 'agency'];
export const CONTRACT_MAX = 100;

export type Product = 'plus' | 'pro';
/** What each Pro tier opens, ranked: another payment's lower tier never replaces a higher one. */
export const RANK: Record<ProTier, number> = { analyst: 0, pro: 1, program: 2, agency: 2 };

/** The stored row. `plusExpires` / `plusSub` appear only beside a Pro tier. */
export interface EntitlementRow {
    tier: EntitlementTier; expires: string; team?: string; contract?: string; addons?: ProAddon[]; sub?: string
    plusExpires?: string; plusSub?: string
}

/** One grant. On a Pro tier, `team` / `addons` left undefined keep the row's own (a renewal keeps an
 * add-on sold by invoice); given, they replace them ('' and [] clear). For seats, omitting the contract
 * renews the existing scope. Naming a different contract or explicitly clearing it resets that scope. */
export interface Grant { tier: EntitlementTier; expires: string; team?: string; contract?: string; addons?: ProAddon[]; sub?: string }

interface ProPart { tier: ProTier; expires: string; team?: string; contract?: string; addons?: ProAddon[]; sub?: string }
interface PlusPart { expires: string; sub?: string }
interface Parts { pro: ProPart | null; plus: PlusPart | null }

// Date.parse normalizes impossible days into next month. Validate the written calendar day
// before applying a timestamp's offset, so a genuine midnight offset remains valid.
const GRANT_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;
export function storedExpiryTime(iso: unknown): number {
    if (typeof iso !== 'string') return NaN;
    // Stored rows predate the current writers. Preserve Date.parse-compatible legacy timestamps
    // (including a space separator and RFC dates) without treating a year or month as a full day.
    const value = iso.trim();
    if (/^\d{1,4}(?:-\d{1,2})?$/.test(value)) return NaN;
    if (!/^\d{4}-\d{2}-\d{2}/.test(value)) return Date.parse(iso);
    const day = value.slice(0, 10);
    const date = new Date(day);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day) ? Date.parse(iso) : NaN;
}
const live = (iso: unknown, now: number) => storedExpiryTime(iso) > now;
const later = (a: string, b: string) => (storedExpiryTime(a) >= storedExpiryTime(b) ? a : b);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
export const seatLabel = (s: string) => s.trim().replace(/\s+/g, ' ');
// Stored labels predate the form's spacing rule. Apply the same limit
// after normalization so padding cannot push significant text off the end.
export const contractLabel = (s: string) => seatLabel(s).slice(0, CONTRACT_MAX).trimEnd();
// Collapse form whitespace before limiting the organization to 100 UTF-16
// units. A cutoff in the middle of a character must not reach the audit log.
export const seatOrganization = (s: string) => seatLabel(s).slice(0, 100).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
/** One contract typed twice in different letter case or spacing is one contract. */
export const seatKey = (s: string) => seatLabel(s).toLowerCase();
/** the contract a seat is under; nothing on a tier that isn't sold by the seat */
export function seatContract(tier: ProTier, v: unknown): string | undefined {
    if (!SEAT_TIERS.includes(tier) || typeof v !== 'string') return undefined;
    // The form limit is in UTF-16 units. Dropping half of a final pair
    // leaves a value that encodeURIComponent cannot put in the save receipt.
    return str(contractLabel(v).replace(/[\uD800-\uDBFF]$/, '').trimEnd());
}
const cleanAddons = (v: unknown): ProAddon[] =>
    [...new Set((Array.isArray(v) ? v : []).filter((a): a is ProAddon => (PRO_ADDONS as readonly string[]).includes(a)))];

/** The row's live parts at `now`; anything malformed or expired is dropped. */
export function entitlementParts(raw: unknown, now = Date.now()): Parts {
    const out: Parts = { pro: null, plus: null };
    if (!raw || typeof raw !== 'object') return out;
    const r = raw as Record<string, unknown>;
    if (!(ENTITLEMENT_TIERS as readonly unknown[]).includes(r.tier)) return out;
    if (isProTier(r.tier)) {
        if (live(r.expires, now)) {
            const addons = cleanAddons(r.addons), contract = seatContract(r.tier, r.contract);
            out.pro = { tier: r.tier, expires: r.expires as string, ...(str(r.team) ? { team: str(r.team) } : {}), ...(contract ? { contract } : {}),
                ...(addons.length ? { addons } : {}), ...(str(r.sub) ? { sub: str(r.sub) } : {}) };
        }
        if (live(r.plusExpires, now)) out.plus = { expires: r.plusExpires as string, ...(str(r.plusSub) ? { sub: str(r.plusSub) } : {}) };
    } else if (live(r.expires, now)) {
        out.plus = { expires: r.expires as string, ...(str(r.sub) ? { sub: str(r.sub) } : {}) };
    }
    return out;
}

/** The row to store for these parts; null = nothing live (delete the key). */
export function entitlementRow(p: Parts): EntitlementRow | null {
    if (p.pro) {
        return { ...p.pro, ...(p.plus ? { plusExpires: p.plus.expires, ...(p.plus.sub ? { plusSub: p.plus.sub } : {}) } : {}) };
    }
    return p.plus ? { tier: 'plus', expires: p.plus.expires, ...(p.plus.sub ? { sub: p.plus.sub } : {}) } : null;
}

/**
 * `current` with `g` granted. `extend` (renewals): the part's expiry never moves back. Without it (the
 * admin form) the expiry is set as given, so a mistake can be corrected. Throws on an unreadable expiry:
 * a bad renewal must never overwrite a good date.
 */
export function grantEntitlement(current: unknown, g: Grant, opts: { now?: number; extend?: boolean } = {}): EntitlementRow | null {
    if (!(ENTITLEMENT_TIERS as readonly unknown[]).includes(g.tier)) throw new RangeError(`grant tier is not a tier: ${String(g.tier).slice(0, 40)}`);
    if (!GRANT_DATE.test(g.expires) || !Number.isFinite(storedExpiryTime(g.expires))) throw new RangeError(`grant expiry is not a date: ${String(g.expires).slice(0, 40)}`);
    const p = entitlementParts(current, opts.now ?? Date.now());
    const expires = (prior: string | undefined) => (opts.extend && prior ? later(prior, g.expires) : g.expires);
    // a Stripe grant owns the part when it is new, already its own, or paid past it. Otherwise the part runs to
    // the later date and keeps its owner (another subscription, or none: hand-made), so this subscription's
    // cancel can't end time paid some other way; its next renewal past that date takes it over.
    // An admin save (no g.sub) always leaves the part hand-made.
    const owner = (part: { sub?: string; expires: string } | null) =>
        (!g.sub ? {} : !part || part.sub === g.sub || storedExpiryTime(g.expires) >= storedExpiryTime(part.expires) ? { sub: g.sub }
            : part.sub ? { sub: part.sub } : {});
    if (isProTier(g.tier)) {
        if (g.sub && p.pro && p.pro.sub !== g.sub && RANK[p.pro.tier] > RANK[g.tier]) {
            // a lower tier paid some other way (another subscription, an invoice, a Payment Link) never replaces a
            // higher one: that runs on, to the later of the two dates, owned as it was. When it ends, the webhook
            // re-applies every live subscription of the address, so this one's tier comes back.
            // ponytail: one Pro slot per row; separate parts per payment if a customer ever needs both tiers shown
            p.pro = { ...p.pro, expires: later(p.pro.expires, g.expires) };
        } else {
            // team and add-ons (sold by invoice) carry over from the live part, or from this same subscription's
            // lapsed part (a renewal a day late); never from an old, unrelated row
            const raw = current && typeof current === 'object' ? current as Record<string, unknown> : {};
            const own = p.pro ?? (g.sub && isProTier(raw.tier) && raw.sub === g.sub ? raw : null);
            // A named seat can renew only its own scope. An explicit clear or the first
            // named grant on an unrecorded seat cannot inherit the previous access.
            // A school and an agency are different scopes even when both invoices
            // have the same label. A blank form field only renews the same tier.
            const switchedSeat = own && isProTier(own.tier) && SEAT_TIERS.includes(own.tier)
                && SEAT_TIERS.includes(g.tier) && own.tier !== g.tier;
            const named = seatContract(g.tier, g.contract);
            const prior = switchedSeat ? undefined : seatContract(g.tier, own?.contract);
            const transfer = switchedSeat || (SEAT_TIERS.includes(g.tier) && g.contract !== undefined
                && (!named || !prior || seatKey(named) !== seatKey(prior)));
            const renew = transfer ? null : own;
            const team = g.team !== undefined ? str(typeof g.team === 'string' ? seatOrganization(g.team) : '') : str(renew?.team);
            // an admin save with no contract given also keeps a lapsed seat's: it is a record, not something bought
            const lapsed = !own && !g.sub && raw.tier === g.tier && SEAT_TIERS.includes(g.tier) ? raw.contract : undefined;
            const contract = g.contract !== undefined ? named : prior ?? seatContract(g.tier, lapsed);
            const addons = g.addons !== undefined ? cleanAddons(g.addons) : cleanAddons(renew?.addons);
            p.pro = { tier: g.tier, expires: expires(p.pro?.expires), ...(team ? { team } : {}), ...(contract ? { contract } : {}), ...(addons.length ? { addons } : {}), ...owner(p.pro) };
        }
        // the same subscription moved from Plus to Pro: Pro includes Plus, and Stripe credited the unused Plus period
        if (g.sub && p.plus?.sub === g.sub) p.plus = null;
    } else {
        p.plus = { expires: expires(p.plus?.expires), ...owner(p.plus) };
        // the same subscription moved from Pro down to Plus: its Pro part ends with the switch
        if (g.sub && p.pro?.sub === g.sub) p.pro = null;
    }
    return entitlementRow(p);
}

/** `current` with the part subscription `sub` paid for (as `product`) ended; a part anything else paid for stays.
 * The admin's Remove deletes the whole row instead; nothing ends a part without naming its subscription. */
export function revokeEntitlement(current: unknown, product: Product, opts: { now?: number; sub: string }): EntitlementRow | null {
    const p = entitlementParts(current, opts.now ?? Date.now());
    if (opts.sub && p[product]?.sub === opts.sub) p[product] = null;
    return entitlementRow(p);
}
