// Merge-safe writes to the one shared entitlement row, `pro:ent:<email>` (Plus and Pro share it).
// Every writer goes through here: the /admin form and the Stripe webhook. Pure; storage is
// resources/pro.ts updateEntitlement.
//
// A row holds up to two live parts:
//   Pro   {tier: analyst|pro|program|agency, expires, team?, addons?, sub?}
//   Plus  {tier: 'plus', expires, sub?}, or, while a Pro tier holds the row, `plusExpires` / `plusSub`
// so paid Plus outlives a Pro tier that ends first. `sub` is the Stripe subscription that paid for the
// part; a Stripe event only ever ends the part its own subscription paid for (never a hand-made grant).
//
// Rules (lane G4): a Plus grant never replaces a Pro tier; a Pro grant keeps the paid Plus end date;
// with `extend` (a renewal) an expiry only moves forward.

import { ENTITLEMENT_TIERS, isProTier, PRO_ADDONS, type EntitlementTier, type ProAddon, type ProTier } from './pro';

export type Product = 'plus' | 'pro';

/** The stored row. `plusExpires` / `plusSub` appear only beside a Pro tier. */
export interface EntitlementRow {
    tier: EntitlementTier; expires: string; team?: string; addons?: ProAddon[]; sub?: string
    plusExpires?: string; plusSub?: string
}

/** One grant. On a Pro tier, `team` / `addons` left undefined keep the row's own (a renewal keeps an
 * add-on sold by invoice); given, they replace them ('' and [] clear). */
export interface Grant { tier: EntitlementTier; expires: string; team?: string; addons?: ProAddon[]; sub?: string }

interface ProPart { tier: ProTier; expires: string; team?: string; addons?: ProAddon[]; sub?: string }
interface PlusPart { expires: string; sub?: string }
interface Parts { pro: ProPart | null; plus: PlusPart | null }

const t = (iso: unknown) => (typeof iso === 'string' ? Date.parse(iso) : NaN);
const live = (iso: unknown, now: number) => Number.isFinite(t(iso)) && t(iso) > now;
const later = (a: string, b: string) => (t(a) >= t(b) ? a : b);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const cleanAddons = (v: unknown): ProAddon[] =>
    (Array.isArray(v) ? v : []).filter((a): a is ProAddon => (PRO_ADDONS as readonly string[]).includes(a));

/** The row's live parts at `now`; anything malformed or expired is dropped. */
export function entitlementParts(raw: unknown, now = Date.now()): Parts {
    const out: Parts = { pro: null, plus: null };
    if (!raw || typeof raw !== 'object') return out;
    const r = raw as Record<string, unknown>;
    if (!(ENTITLEMENT_TIERS as readonly unknown[]).includes(r.tier)) return out;
    if (isProTier(r.tier)) {
        if (live(r.expires, now)) {
            const addons = cleanAddons(r.addons);
            out.pro = { tier: r.tier, expires: r.expires as string, ...(str(r.team) ? { team: str(r.team) } : {}),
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
 * admin form) the expiry is set as given, so a mistake can be corrected.
 */
export function grantEntitlement(current: unknown, g: Grant, opts: { now?: number; extend?: boolean } = {}): EntitlementRow | null {
    const p = entitlementParts(current, opts.now ?? Date.now());
    const expires = (prior: string | undefined) => (opts.extend && prior ? later(prior, g.expires) : g.expires);
    if (isProTier(g.tier)) {
        const team = g.team !== undefined ? str(g.team.slice(0, 100)) : p.pro?.team;
        const addons = g.addons !== undefined ? cleanAddons(g.addons) : p.pro?.addons ?? [];
        const sub = g.sub ?? p.pro?.sub;
        p.pro = { tier: g.tier, expires: expires(p.pro?.expires), ...(team ? { team } : {}), ...(addons.length ? { addons } : {}), ...(sub ? { sub } : {}) };
        // the same subscription moved from Plus to Pro: Pro includes Plus, and Stripe credited the unused Plus period
        if (g.sub && p.plus?.sub === g.sub) p.plus = null;
    } else {
        const sub = g.sub ?? p.plus?.sub;
        p.plus = { expires: expires(p.plus?.expires), ...(sub ? { sub } : {}) };
        // the same subscription moved from Pro down to Plus: its Pro part ends with the switch
        if (g.sub && p.pro?.sub === g.sub) p.pro = null;
    }
    return entitlementRow(p);
}

/** `current` with `product`'s part ended. With `sub`, only a part that subscription paid for ends. */
export function revokeEntitlement(current: unknown, product: Product, opts: { now?: number; sub?: string } = {}): EntitlementRow | null {
    const p = entitlementParts(current, opts.now ?? Date.now());
    if (p[product] && (!opts.sub || p[product]!.sub === opts.sub)) p[product] = null;
    return entitlementRow(p);
}
