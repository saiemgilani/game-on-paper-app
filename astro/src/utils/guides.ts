/** The football guides ('guides', /guides and /nfl/guides): which there are. The words are in components/guides/. */
import { leaguePath } from './league';
import { METRIC_YEAR } from './constants';
import { metricPage, metricPagePath } from './metricPages';
import type { FootballLeague } from './teamLeaders';

/** the season the guides' rules, dates and sites are written for: read the new rule books and change both together */
export const GUIDE_SEASON = 2026;

export interface Guide { slug: 'rules' | 'positions' | 'formations' | 'playoff'; name: string; blurb: Record<FootballLeague, string> }

export const GUIDES: readonly Guide[] = [
    { slug: 'rules', name: 'Rules', blurb: { cfb: 'Downs, scoring, clock, overtime and the penalties that decide games, with what changed in 2026.', nfl: 'Downs, scoring, clock, overtime and kickoffs, with what changed in 2026.' } },
    { slug: 'positions', name: 'Positions', blurb: { cfb: 'What each position does and the numbers that judge it.', nfl: 'What each position does and the numbers that judge it.' } },
    { slug: 'formations', name: 'Formations', blurb: { cfb: 'How offenses and defenses line up, and why.', nfl: 'How offenses and defenses line up, and why.' } },
    { slug: 'playoff', name: 'The Playoff', blurb: { cfb: 'Who gets in, how the bracket is seeded and where each round is played.', nfl: 'Who gets in, how teams are seeded and how the bracket works.' } },
];
export const guide = (slug: string | undefined): Guide | null => GUIDES.find((g) => g.slug === slug) ?? null;
export const guidePath = (league: FootballLeague, slug?: Guide['slug']): string => leaguePath(league, slug ? `/guides/${slug}` : '/guides');

/** What a guide links a number to: its metric page once that is on, else the season leaderboard sorted by it. */
export function guideMetric(league: FootballLeague, slug: string, metricPagesOn: boolean): { name: string; href: string } {
    const page = metricPage(slug);
    if (!page) throw new Error(`no metric page: ${slug}`);
    const board = `/year/${METRIC_YEAR}/${page.kind === 'team' ? 'teams' : 'players'}/${page.category}?sort=${page.metric}`;
    return { name: page.name, href: metricPagesOn ? metricPagePath(league, slug) : leaguePath(league, board) };
}

/** One offensive or defensive alignment for GuideFormation.astro: x runs from -54 to 54 across the field (linemen are drawn wider apart than they stand), y is yards off the ball. */
export interface Spot { at: string; x: number; y: number }
export interface Formation { name: string; side: 'offense' | 'defense'; about: string; spots: Spot[]; /** in one league's guide alone */ only?: FootballLeague }

const LINE: Spot[] = ['LT', 'LG', 'C', 'RG', 'RT'].map((at, i) => ({ at, x: (i - 2) * 7, y: 0 }));
const FRONT4: Spot[] = [{ at: 'DE', x: -15, y: 1 }, { at: 'DT', x: -4, y: 1 }, { at: 'DT', x: 4, y: 1 }, { at: 'DE', x: 15, y: 1 }];
const CORNERS: Spot[] = [{ at: 'CB', x: -48, y: 5 }, { at: 'CB', x: 48, y: 5 }];
const SAFETIES: Spot[] = [{ at: 'FS', x: -18, y: 11 }, { at: 'SS', x: 18, y: 11 }];

export const FORMATIONS: readonly Formation[] = [
    {
        name: 'Shotgun Spread', side: 'offense',
        about: 'The quarterback takes the snap about five yards back, with three or more receivers across the field. It gives a clear view of the defense and leaves fewer defenders near the ball to stop a run.',
        spots: [...LINE, { at: 'TE', x: 21, y: 0 }, { at: 'WR', x: -48, y: 0 }, { at: 'WR', x: -30, y: 1 }, { at: 'WR', x: 48, y: 1 }, { at: 'QB', x: 0, y: 5 }, { at: 'RB', x: -7, y: 5 }],
    },
    {
        name: 'Pistol', side: 'offense',
        about: 'A shorter shotgun with the running back straight behind the quarterback. The back runs downhill to either side, so the defense gets no hint from where they stand.',
        spots: [...LINE, { at: 'TE', x: 21, y: 0 }, { at: 'WR', x: -48, y: 0 }, { at: 'WR', x: -30, y: 1 }, { at: 'WR', x: 48, y: 1 }, { at: 'QB', x: 0, y: 4 }, { at: 'RB', x: 0, y: 7.5 }],
    },
    {
        name: 'I Formation', side: 'offense',
        about: 'The quarterback is under center with a fullback and a running back in a line behind. It is built for power runs and for play-action passes that look like them.',
        spots: [...LINE, { at: 'TE', x: 21, y: 0 }, { at: 'WR', x: -48, y: 0 }, { at: 'WR', x: 48, y: 1 }, { at: 'QB', x: 0, y: 1.5 }, { at: 'FB', x: 0, y: 4.5 }, { at: 'RB', x: 0, y: 7.5 }],
    },
    {
        name: 'Flexbone (Triple Option)', side: 'offense', only: 'cfb',
        about: 'A fullback lines up close behind the quarterback, with a slotback just outside each tackle. On the triple option the quarterback hands to the fullback, keeps the ball or pitches it to a slotback, reading an unblocked defender each time.',
        spots: [...LINE, { at: 'WR', x: -48, y: 0 }, { at: 'WR', x: 48, y: 0 }, { at: 'QB', x: 0, y: 1.5 }, { at: 'FB', x: 0, y: 4.5 }, { at: 'SB', x: -21, y: 1.5 }, { at: 'SB', x: 21, y: 1.5 }],
    },
    {
        name: 'Empty', side: 'offense',
        about: 'No one lines up beside or behind the quarterback: all five eligible receivers are spread out. The defense has to show its coverage, but only the five linemen are left to block.',
        spots: [...LINE, { at: 'TE', x: 24, y: 1 }, { at: 'WR', x: -48, y: 0 }, { at: 'WR', x: -34, y: 1 }, { at: 'RB', x: -22, y: 1 }, { at: 'WR', x: 48, y: 0 }, { at: 'QB', x: 0, y: 5 }],
    },
    {
        name: '4-3', side: 'defense',
        about: 'Four linemen and three linebackers. The linemen rush the passer mostly on their own, which leaves seven defenders to cover.',
        spots: [...FRONT4, { at: 'LB', x: -15, y: 5 }, { at: 'LB', x: 0, y: 5 }, { at: 'LB', x: 15, y: 5 }, ...CORNERS, ...SAFETIES],
    },
    {
        name: '3-4', side: 'defense',
        about: 'Three linemen and four linebackers. Any of the linebackers can be the fourth rusher, so the offense has to work out who is coming.',
        spots: [{ at: 'DE', x: -9, y: 1 }, { at: 'NT', x: 0, y: 1 }, { at: 'DE', x: 9, y: 1 }, { at: 'OLB', x: -21, y: 1.5 }, { at: 'LB', x: -6, y: 5 }, { at: 'LB', x: 6, y: 5 }, { at: 'OLB', x: 21, y: 1.5 }, ...CORNERS, ...SAFETIES],
    },
    {
        name: 'Nickel', side: 'defense',
        about: 'A fifth defensive back comes in for a linebacker to cover a third receiver. Offenses use three receivers so often that many teams now play this more than any other group.',
        spots: [...FRONT4, { at: 'LB', x: -7, y: 5 }, { at: 'LB', x: 7, y: 5 }, { at: 'NB', x: -30, y: 5 }, ...CORNERS, ...SAFETIES],
    },
    {
        name: 'Dime', side: 'defense',
        about: 'Six defensive backs, for third and long and late leads. It covers the pass well and gives up size against the run.',
        spots: [...FRONT4, { at: 'LB', x: 0, y: 5 }, { at: 'NB', x: -30, y: 5 }, { at: 'DB', x: 30, y: 5 }, ...CORNERS, ...SAFETIES],
    },
];
