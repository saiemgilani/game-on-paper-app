import { readFileSync } from 'node:fs';

// The original hub capture projected no season column. Join it from the corresponding
// scoreboard snapshots (fixtures/README.md), independently of the query under test.
const read = (name: string) => JSON.parse(readFileSync(new URL('../fixtures/' + name + '.json', import.meta.url), 'utf8'));
export const capturedHubLines = read('hub-game-lines') as Record<string, any[]>;
for (const [league, board] of Object.entries({
    nba: 'nba/scoreboard-20250115', wnba: 'wnba/scoreboard-20250801',
    mbb: 'mbb/scoreboard-20250222-top25', wbb: 'wbb/scoreboard-20260207-top25',
})) {
    const events = read(board).content.sbData.events;
    for (const line of capturedHubLines[league]) {
        line.season = events.find((e: { id: string }) => e.id === String(line.game_id)).season.year;
    }
}
