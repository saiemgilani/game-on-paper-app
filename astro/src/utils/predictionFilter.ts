/**
 * The prediction tracker's Games filters: a conference (college), a team and an Eastern day. `?conference=` is a conferenceSlug, `?team=` ESPN's id and
 * `?date=` YYYY-MM-DD. The choices come from the season's own games, so a value none of them has is no choice and is ignored.
 */
import { conferenceSlug } from './conferenceFilter';
import { easternDate } from './gameInfo';
import type { PredictionRecord } from './predictionScores';

export interface GameChoice { value: string; label: string }
export interface GameFilter { conference: string; team: string; date: string }
export interface GameFilters { picked: GameFilter; conferences: GameChoice[]; teams: GameChoice[]; dates: GameChoice[]; games: PredictionRecord[] }

const byLabel = (a: GameChoice, b: GameChoice) => a.label.localeCompare(b.label);
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** The season's games that fit the URL's choices, newest first. `conferences` is team id -> conference that season; `nameOf` a team's name. */
export function filterGames(records: readonly PredictionRecord[], params: URLSearchParams, conferences: ReadonlyMap<string, string>, nameOf: (id: string, abbr: string) => string): GameFilters {
    const abbrs = new Map(records.flatMap((r) => [r.away, r.home]).map((t) => [t.id, t.abbr])), teams = [...abbrs].map(([id, abbr]) => [id, nameOf(id, abbr)] as const);
    // a college basketball season is thousands of games at a few hundred start times, and each reading of a day is slow
    const dayAt = new Map([...new Set(records.map((r) => r.kickoff))].map((k) => [k, easternDate(k)]));
    const days = [...new Set([...dayAt.values()].flatMap((d) => d ?? []))].sort().reverse();
    const slugOf = (id: string) => { const name = conferences.get(id); return name === undefined ? null : conferenceSlug(name); };
    const choices = {
        conferences: [...new Set(teams.flatMap(([id]) => conferences.get(id) ?? []))].map((label) => ({ value: conferenceSlug(label), label })).sort(byLabel),
        teams: teams.map(([value, label]) => ({ value, label })).sort(byLabel),
        dates: days.map((value) => ({ value, label: dayLabel(value) })),
    };
    const pick = (name: string, from: readonly GameChoice[]) => from.find((c) => c.value === params.get(name))?.value ?? '';
    const picked = { conference: pick('conference', choices.conferences), team: pick('team', choices.teams), date: pick('date', choices.dates) };
    const games = records.filter((r) => (!picked.conference || [r.home.id, r.away.id].some((id) => slugOf(id) === picked.conference))
        && (!picked.team || r.home.id === picked.team || r.away.id === picked.team) && (!picked.date || dayAt.get(r.kickoff) === picked.date))
        .sort((a, b) => Date.parse(b.kickoff) - Date.parse(a.kickoff));
    return { picked, ...choices, games };
}
