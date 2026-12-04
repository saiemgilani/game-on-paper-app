import type { GameStory, StoryHeader } from '../../src/utils/gameStory';

/**
 * A fixture story re-pointed at another game's header: its two teams' ids become the header's (home for home, away
 * for away) wherever they appear, and its summary ends on the header's score, so storyView's header check passes.
 * The render tests borrow one real game's story for another game's page; without this the page (rightly) hides it.
 * Only the summary and the team ids are made coherent: the moment's, periods' and runs' running scores stay the
 * borrowed game's (storyMatchesHeader reads the summary alone).
 */
export function storyFor(story: GameStory, h: StoryHeader): GameStory {
    const s = story.summary;
    const ids = new Map<number, number>([[Number(s.home_team_id), Number(h.homeId)], [Number(s.away_team_id), Number(h.awayId)]]);
    const id = <T extends number | null>(v: T): T => (v == null ? v : (ids.get(Number(v)) ?? v)) as T;
    const home = Number(h.homeScore);
    const away = Number(h.awayScore);
    const decided = home !== away;
    const winner = decided ? (home > away ? Number(h.homeId) : Number(h.awayId)) : null;
    return {
        ...story,
        summary: {
            ...s, home_team_id: Number(h.homeId), away_team_id: Number(h.awayId), home_score: home, away_score: away,
            decided, margin: Math.abs(home - away), winner_team_id: winner,
            loser_team_id: decided ? (winner === Number(h.homeId) ? Number(h.awayId) : Number(h.homeId)) : null,
        },
        moment: story.moment ? { ...story.moment, team_id: id(story.moment.team_id) } : null,
        runs: (story.runs ?? []).map((r) => ({ ...r, team_id: id(r.team_id) })),
        performers: (story.performers ?? []).map((p) => ({ ...p, team_id: id(p.team_id) })),
    };
}
