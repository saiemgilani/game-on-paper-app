/**
 * The six self-serve prices as Stripe returns them (the fields Checkout reads), by lookup key. Written out by hand, not
 * taken from utils/billing.ts, so a changed plan fails a test until the decided price is changed here too. The ids are made up.
 */
export interface StripePrice {
    id: string;
    unit_amount: number | null;
    currency: string;
    recurring: { interval: string; interval_count: number };
}
const price = (id: string, unit_amount: number, interval: 'month' | 'year'): StripePrice =>
    ({ id, unit_amount, currency: 'usd', recurring: { interval, interval_count: 1 } });

export const STRIPE_PRICES: Record<string, StripePrice> = {
    gop_plus_annual: price('price_plus_y', 5500, 'year'),
    gop_plus_monthly: price('price_plus_m', 600, 'month'),
    gop_analyst_annual: price('price_analyst_y', 24900, 'year'),
    gop_analyst_monthly: price('price_analyst_m', 2900, 'month'),
    gop_pro_annual: price('price_pro_y', 149900, 'year'),
    gop_pro_monthly: price('price_pro_m', 17900, 'month'),
};
