import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { NGS_BOARDS, ngsRows } from '../src/utils/ngs';
import { warPanel } from '../src/utils/playerWar';
import PlayerValue from '../src/components/nba/PlayerValue.astro';

test('tracking rows preserve a readable player identity without stringifying malformed labels', () => {
    const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-ngs-2025.json', import.meta.url)).toString());
    for (const board of NGS_BOARDS) {
        const [first] = fx[board.slug];
        const row = (name: unknown) => ngsRows([{ ...first, player_display_name: name }], new Map(), board, board.sort)[0];
        expect(row(first.player_display_name).name).toBe(first.player_display_name);
        for (const name of [null, '  ', {}, 0]) {
            expect(row(name)).toMatchObject({ name: first.player_gsis_id, gsis: first.player_gsis_id, values: row(first.player_display_name).values });
        }
    }
});

test('an incomplete or reversed WAR interval is omitted without losing the player value', async () => {
    const players = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/player-war.json.gz', import.meta.url))).toString());
    for (const group of ['nba', 'wnba', 'mbbTeam', 'wbbTeam']) {
        for (const row of players[group]) {
            expect(warPanel([row])!.war).toMatchObject({ value: row.war, lo: row.war_lo, hi: row.war_hi });
            for (const patch of [{ war_lo: row.war_hi, war_hi: row.war_lo }, { war_lo: null }, { war_hi: Infinity }]) {
                expect(warPanel([{ ...row, ...patch }])!.war).toMatchObject({ value: row.war, lo: null, hi: null });
            }
        }
    }
    const [row] = players.nba;
    const html = await (await AstroContainer.create()).renderToString(PlayerValue, {
        props: { war: [{ ...row, war_lo: row.war_hi, war_hi: row.war_lo }], season: row.season, name: row.player_name },
        locals: { league: 'nba' } as App.Locals,
    });
    expect(html).toContain('no interval yet');
    expect(html).toContain('>' + row.war.toFixed(1) + '</td>');
});
