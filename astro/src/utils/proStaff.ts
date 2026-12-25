/**
 * The college basketball staff workspace's two pages (ACC-2026-0541): what differs between the men's and the women's, and who
 * opens each. The page body is components/pro/staff/StaffWorkspace.astro.
 */
import { isFeatureEnabled } from './features';
import { proAllows, type ProViewer } from './pro';

export type StaffLeague = 'mbb' | 'wbb';
interface StaffPage {
    path: string;
    title: string;
    flag: 'pro-mbb-staff' | 'pro-wbb-staff';
    /** the sections it sits in: the league, whose tables every sheet reads, and the men's part of Pro */
    inside: readonly ('pro-mbb' | StaffLeague)[];
    /** possessions a side in an average game / 100: the scale for a team with no season rates */
    scale: number;
    /** the games utils/staffReport.ts MINUTES_SLOPE was measured on */
    studied: string;
}
export const STAFF_PAGES: Record<StaffLeague, StaffPage> = {
    mbb: { path: '/pro/mbb/staff', title: "Men's college basketball", flag: 'pro-mbb-staff', inside: ['pro-mbb', 'mbb'], scale: 0.69, studied: '11,497 games of 2024-25 and 2025-26' },
    // the average Division I team's 2025-26 pace is 71.4
    wbb: { path: '/pro/wbb/staff', title: "Women's college basketball", flag: 'pro-wbb-staff', inside: ['wbb'], scale: 0.71, studied: "16,754 women's games of 2023-24 to 2025-26" },
};

/** Whether the league's workspace is open here, whoever is asking. */
export const staffOn = (league: StaffLeague, locals: App.Locals): boolean => [STAFF_PAGES[league].flag, ...STAFF_PAGES[league].inside].every((f) => isFeatureEnabled(f, locals));

/**
 * What the page does with this request before it reads anything: '404' while it is off, 'pricing' for a viewer whose plan doesn't
 * open it. The middleware asks too; the page asks again so it is safe alone.
 */
export function staffPageGate(league: StaffLeague, locals: App.Locals): '404' | 'pricing' | null {
    if (!staffOn(league, locals)) return '404';
    return locals.pro && proAllows(locals.pro as ProViewer, STAFF_PAGES[league].path) ? null : 'pricing';
}
