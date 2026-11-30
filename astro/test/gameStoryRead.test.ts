import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// resources/gameStory.ts over the six game_story_* tables: real rows (fixtures/game-story-api-nba-401910042.json).
const rows = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'game-story-api-nba-401910042.json'), 'utf8'));
const reads: string[] = [];
let fail: number | null = null;
vi.mock('../src/resources/sdv', async (orig) => {
    const real: any = await orig();
    return {
        ...real,
        retrieveRowsFrom: async (src: { schema: string }, table: string, q: Record<string, string>) => {
            reads.push(`${src.schema}.${table}?game_id=${q.game_id}`);
            if (fail != null) throw new real.SDVRequestError(fail, table, 'test');
            return rows[table.replace('game_story_', '')] ?? [];
        },
    };
});
const { retrieveGameStory } = await import('../src/resources/gameStory');
const NBA = { apiBase: 'https://data.sportsdataverse.org/v1/nba', schema: 'nba', namespace: 'nba-games' };

describe('retrieveGameStory', () => {
    it('reads the six tables of the game and assembles its story', async () => {
        reads.length = 0;
        fail = null;
        const s = await retrieveGameStory(NBA, '401910042');
        expect(reads.sort()).toEqual(['edges', 'moment', 'performers', 'periods', 'runs', 'summary'].map((f) => `nba.game_story_${f}?game_id=401910042`));
        expect(s!.summary.winner_team_id).toBe(rows.summary[0].winner_team_id);
        expect(s!.edges[0].rank).toBe(1);
    });

    it('falls back (null) when the tables are not deployed, and throws on an outage', async () => {
        fail = 404;
        await expect(retrieveGameStory(NBA, '401910042')).resolves.toBeNull();
        fail = 503;
        await expect(retrieveGameStory(NBA, '401910042')).rejects.toThrow();
        fail = null;
    });

    it('never reads an id that is not an ESPN game id', async () => {
        reads.length = 0;
        await expect(retrieveGameStory(NBA, '1;drop')).resolves.toBeNull();
        expect(reads).toEqual([]);
    });
});
