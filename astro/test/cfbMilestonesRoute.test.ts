/** /milestones reads five tables: one loaded without the others is a failed read, and a season with none of them yet is not. */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, expect, test, vi } from 'vitest';

const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-milestones.json.gz', import.meta.url))).toString())['2026'];
const feed = { empty: [] as string[] };
vi.mock('../src/resources/playerScores', async (orig) => ({
    ...(await orig<typeof import('../src/resources/playerScores')>()),
    retrieveListTeams: async () => (feed.empty.includes('teams') ? [] : data.teams.map(([team_id, pos_team]: [number, string]) => ({ team_id, pos_team }))),
}));
vi.mock('../src/resources/whatIf', async (orig) => ({
    ...(await orig<typeof import('../src/resources/whatIf')>()),
    retrieveSeasonSchedule: async () => (feed.empty.includes('games') ? [] : data.games),
    retrieveYardLines: async (_s: number, stat: string) => (feed.empty.includes('lines') ? [] : data.lines[stat]),
}));
const { prepareMilestones } = await import('../src/routes/whatIf');
const load = () => prepareMilestones({ params: {}, url: new URL('https://gameonpaper.com/milestones'), locals: {}, cache: { set: () => {} }, response: { headers: new Headers(), status: 200 } } as any);
beforeEach(() => { feed.empty = []; });

test('all of them', async () => {
    expect((await load()).boards!.map((b) => b.passed.length)).not.toContain(0);
});
test.each(['teams', 'games'])('box scores without the %s', async (name) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    feed.empty = [name];
    expect((await load()).boards).toBeNull();
});
test('a season not played yet', async () => {
    feed.empty = ['teams', 'games', 'lines'];
    expect((await load()).boards).toHaveLength(3);
});
