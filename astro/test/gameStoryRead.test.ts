import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeTable, InvalidPayload, type TableCheck } from '../src/resources/sdv/response';

// resources/gameStory.ts over the six game_story_* tables: real rows (fixtures/game-story-api-nba-401910042.json).
const rows = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'game-story-api-nba-401910042.json'), 'utf8'));
const college = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'game-story-api-cfb-401856874.json'), 'utf8'));
const reads: string[] = [];
let fail: number | null = null;
vi.mock('../src/resources/sdv', async (orig) => {
    const real: any = await orig();
    return {
        ...real,
        retrieveRowsFrom: async (src: { schema: string }, table: string, q: Record<string, string>,
            _ttl: unknown, _strict: boolean, _timeout: number, check: TableCheck) => {
            reads.push(`${src.schema}.${table}?game_id=${q.game_id}`);
            if (fail != null) throw new real.SDVRequestError(fail, table, 'test');
            const capture = src.schema === 'cfb' ? college : rows;
            return decodeTable({ data: capture[table.replace('game_story_', '')] ?? [] }, table, check).data;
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

    it('rejects a complete, internally consistent story for a different game', async () => {
        const cfb = { apiBase: 'https://data.sportsdataverse.org/v1/cfb', schema: 'cfb', namespace: '' };
        await expect(retrieveGameStory(cfb, '401856874')).resolves.toMatchObject({ summary: { game_id: 401856874 } });
        await expect(retrieveGameStory(cfb, '401628333')).rejects.toBeInstanceOf(InvalidPayload);
    });

    it.each(Object.keys(rows))('requires the ESPN game ID on every API %s row', async frame => {
        const row = rows[frame][0];
        const { game_id: _id, ...unkeyed } = row;
        rows[frame][0] = unkeyed;
        try {
            await expect(retrieveGameStory(NBA, '401910042')).rejects.toBeInstanceOf(InvalidPayload);
        } finally {
            rows[frame][0] = row;
        }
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
