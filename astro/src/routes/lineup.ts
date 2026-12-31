/**
 * Page-side step of the award ballot (/ballot, 'cfb-award-ballot'), the all-time roster (/all-time-roster, 'cfb-all-time-roster') and
 * conference history (/conferences/history, 'cfb-conference-history'). The view from the URL, the reads and the cache policy run in the page
 * frontmatter while the response headers are open. A read that failed is `null` in the props: the page keeps its controls, answers 503 and is
 * never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveBallotRows, retrieveRosterRows } from '../resources/lineup';
import { readSeason } from '../resources/playerScores';
import { conferenceHistory, type ConferenceHistory, type MemberRow } from '../utils/conferenceHistory';
import { LADDER_FIRST_SEASON } from '../utils/conferenceLadder';
import { METRIC_YEAR } from '../utils/constants';
import { PLUS_TEASER_ROWS, playerSectionLocked } from '../utils/plus';
import { DEFENSE, DEFENSE_FROM, SLOTS, candidates, type Candidate, type SlotGroup } from '../utils/lineup';
import { SCORE_FIRST_SEASON } from '../utils/playerScores';
import { setCache, uncacheable } from './basketball/cache';

const HOUR = 60 * 60;
const HOLD = { maxAge: 6 * HOUR, swr: 6 * HOUR, tags: ['season'] };
/** How many leaders each spot offers. */
const LEADERS = 20;

function failed(Astro: AstroGlobal, what: string, err: unknown): null {
    console.error(`ERROR while reading ${what}: ${err}`);
    uncacheable(Astro);
    Astro.response.status = 503;
    Astro.response.headers.set('Retry-After', '60');
    return null;
}

export interface BallotProps { season: number; seasons: number[]; groups: SlotGroup[]; /** null: the read failed. undefined: no players yet */ options: Record<string, Candidate[]> | null | undefined }
export async function prepareBallot(Astro: AstroGlobal): Promise<BallotProps> {
    Astro.locals.league = 'cfb';
    const seasons = Array.from({ length: METRIC_YEAR - SCORE_FIRST_SEASON + 1 }, (_, i) => METRIC_YEAR - i);
    const season = seasons.find((s) => String(s) === Astro.url.searchParams.get('season')) ?? METRIC_YEAR;
    const groups = SLOTS.map((s) => s.group).filter((g) => season >= DEFENSE_FROM || !DEFENSE.includes(g));
    try {
        const rows = await retrieveBallotRows(season, groups);
        if (rows) setCache(Astro, HOLD); else uncacheable(Astro);
        return { season, seasons, groups, options: rows ? candidates(rows, groups, LEADERS, false) : undefined };
    } catch (e) {
        return { season, seasons, groups, options: failed(Astro, `the ${season} player tables`, e) };
    }
}

export interface RosterProps { /** Plus launched and this reader is without it: one team, with the first few of each spot */ locked: boolean; team: { id: string; name: string } | null; teams: { id: string; name: string }[]; groups: SlotGroup[]; options: Record<string, Candidate[]> | null | undefined }
/** The team a bare address opens on. */
const DEFAULT_TEAM = '61';
export async function prepareAllTimeRoster(Astro: AstroGlobal): Promise<RosterProps> {
    Astro.locals.league = 'cfb';
    const locked = playerSectionLocked(Astro.locals);
    const groups = SLOTS.map((s) => s.group).filter((g) => !DEFENSE.includes(g));
    let teams: RosterProps['teams'] = [], team: RosterProps['team'] = null;
    try {
        const names = await readSeason<{ team_id: number | string; pos_team: string }>('team_summaries', METRIC_YEAR, 'team_id,pos_team');
        teams = names.map((t) => ({ id: String(t.team_id), name: t.pos_team })).sort((a, b) => a.name.localeCompare(b.name));
        team = (!locked && teams.find((t) => t.id === Astro.url.searchParams.get('team'))) || (teams.find((t) => t.id === DEFAULT_TEAM) ?? null);
        if (locked) teams = [];
        const rows = team && await retrieveRosterRows(team.id, team.name);
        if (rows) setCache(Astro, HOLD); else uncacheable(Astro);
        return { team, teams, groups, locked, options: rows ? candidates(rows, groups, locked ? PLUS_TEASER_ROWS : LEADERS, true) : undefined };
    } catch (e) {
        return { team, teams, groups, locked, options: failed(Astro, "a team's player tables", e) };
    }
}

export interface ConferenceProps { conference: string | null; /** null: the read failed. undefined: no seasons to compare */ history: ConferenceHistory | null | undefined }
export async function prepareConferenceHistory(Astro: AstroGlobal): Promise<ConferenceProps> {
    Astro.locals.league = 'cfb';
    try {
        const rows = await readSeason<MemberRow>('team_summaries', null, 'season,team_id,pos_team,conference,net_adj_epa_rank', { season__gte: String(LADDER_FIRST_SEASON) });
        const history = conferenceHistory(rows) ?? undefined;
        if (history) setCache(Astro, HOLD); else uncacheable(Astro);
        const asked = Astro.url.searchParams.get('conference');
        return { history, conference: history ? history.conferences.find((c) => c === asked) ?? 'SEC' : null };
    } catch (e) {
        return { conference: null, history: failed(Astro, 'the conference tables', e) };
    }
}
