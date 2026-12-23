import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import type { EspnPlayerRow } from '../src/utils/officialBox';
import { performerBoxLine, storyBoxLines, storyView, type GameStory } from '../src/utils/gameStory';
import { renderLocals } from './helpers/renderLocals';
import { storyFor } from './helpers/storyFor';

// 'game-story-box-line' (ACC-2026-0304): the top performer's ESPN box line under the name in "How they won it".
// Real stories and real ESPN boxes only.
const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const page = (name: string) => gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString();
interface Case { league: string; season: number; performer: { game_id: number; team_id: number; player_id: number; player_name: string }; line: string | null; espn_players: EspnPlayerRow[] }
const cases: Case[] = read('game-story-box-lines.json');
const caseOf = (name: string) => cases.find((c) => c.performer.player_name === name)!;

const payloads: Record<string, string> = { '/nfl/401671789/process': page('game-401671789-nfl'), '/cfb/401752696/process': page('game-401752696') };
vi.mock('../src/resources/gameStory', () => ({ retrieveGameStory: async () => null }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const hit = Object.keys(payloads).find((k) => String(url).includes(k));
        if (!hit) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(payloads[hit], { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));

describe('performerBoxLine', () => {
    // typed by hand from ESPN's box scores, one per rule
    test.each([
        ['Cole Payton', '15/17, 212 yds, 1 TD, 0 INT; 10 car, 74 yds, 2 TD'], // passing leads, rushing earns its place
        ['Elijah Sarratt', '7 rec, 156 yds, 1 TD'],
        ['CeeDee Lamb', '6 rec, 111 yds, 0 TD'], // the NFL box's targets are left out
        ['Kyron Drones', '22/33, 322 yds, 2 TD, 1 INT'], // his carries had neither a touchdown nor 50 yards
        ['Dak Prescott', '31/40, 319 yds, 3 TD, 0 INT; 1 car, 2 yds, 1 TD'], // a touchdown is enough
        ['Tarean Folston', '18 car, 98 yds, 2 TD; 5 rec, 71 yds, 1 TD'], // no passing: the most yards leads
        ['Teddy Hoffmann', '1/1, 59 yds, 1 TD, 0 INT; 4 rec, 55 yds, 1 TD'], // a receiver's trick-play pass
        ['Marquise Williams', '24/41, 303 yds, 2 TD, 1 INT; 18 car, 132 yds, 1 TD; 1 rec, 23 yds, 1 TD'], // the longest on record
        ['T.Brady', null], // ESPN's 2005 passing row has no yards
        ['Brady Anderson', null], // no box for the game
    ])('%s: %s', (name, line) => {
        const c = caseOf(name);
        expect(performerBoxLine(c.performer, c.espn_players)).toBe(line);
    });

    test('every fixture row prints what the study computed on its own', () => {
        expect(cases.length).toBe(20);
        for (const c of cases) expect(performerBoxLine(c.performer, c.espn_players), c.performer.player_name).toBe(c.line);
    });

    test("a teammate who shares an initial and surname lends no numbers: Dante Moore's line leaves out Dakorien Moore's", () => {
        const c = caseOf('Dante Moore');
        expect(c.espn_players.some((r) => r.athlete === 'Dakorien Moore' && r.category === 'receiving')).toBe(true);
        expect(performerBoxLine(c.performer, c.espn_players)).toBe('21/31, 305 yds, 4 TD, 0 INT; 7 car, 53 yds, 0 TD');
        // no id: no line, rather than a guess by name
        expect(performerBoxLine({ ...c.performer, player_id: null }, c.espn_players)).toBeNull();
    });

    test('no box, no line', () => {
        for (const none of [undefined, null, []]) expect(performerBoxLine(caseOf('Cole Payton').performer, none)).toBeNull();
    });
});

describe('storyBoxLines', () => {
    const story: GameStory = read('game-story-cfb-401628333.json');
    const box = cases.filter((c) => c.performer.game_id === 401628333).flatMap((c) => c.espn_players);

    test('one line per team', () => {
        expect(storyBoxLines(storyView(story, true)!, box)).toEqual({
            238: '12/16, 190 yds, 2 TD, 0 INT; 26 car, 104 yds, 1 TD', 259: '22/33, 322 yds, 2 TD, 1 INT',
        });
    });

    test('none on a partial play-by-play, whose EPA covers only the plays recorded, and none on basketball', () => {
        const view = storyView(story, true)!;
        expect(storyBoxLines({ ...view, partial: true }, box)).toEqual({});
        expect(storyBoxLines({ ...view, unitLabel: 'Pts' }, box)).toEqual({});
        expect(storyBoxLines(storyView(read('game-story-nba-401810169.json'), false)!, box)).toEqual({});
    });
});

describe('the football game page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

    // the panel of a real game with two of its own players and their real ids, one a side, as top performers; the edges and
    // moment are borrowed from another real story, re-pointed at this header (helpers/storyFor)
    const panel = async (league: 'cfb' | 'nfl', id: number, top: Record<number, [number, string, number]>, opts: { preview?: boolean; flags?: Record<string, boolean>; noBox?: boolean } = {}) => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const { default: GamePage } = await import('../src/components/game/GamePage.astro');
        const game: any = await retrieveProcessedGame(id, 30, league);
        const side = (s: string) => game.header.competitions[0].competitors.find((c: any) => c.homeAway === s);
        const h = { homeId: side('home').team.id, awayId: side('away').team.id, homeScore: side('home').score, awayScore: side('away').score };
        const s = storyFor(read('game-story-nfl-401772921.json'), h);
        game.gameStory = { ...s, performers: s.performers.map((p) => { const [player_id, player_name, value] = top[p.team_id]; return { ...p, game_id: id, player_id, player_name, value }; }) };
        if (opts.noBox) delete game.advBoxScore.espn_players;
        const path = league === 'nfl' ? `/nfl/game/${id}` : `/game/${id}`;
        const html = await container.renderToString(GamePage, {
            props: { id, game, league }, request: new Request(`https://gameonpaper.com${path}`),
            locals: renderLocals({ league, preview: opts.preview ?? true, flagOverrides: { 'game-links': false, ...opts.flags } }),
        });
        const from = html.indexOf('aria-label="Runs and top performers"');
        expect(from).toBeGreaterThan(-1);
        return { html, table: html.slice(from, html.indexOf('</table>', from)) };
    };
    const NFL = { 12: [3139477, 'Patrick Mahomes', 12.1], 33: [4361050, 'Isaiah Likely', 4.3] } as Record<number, [number, string, number]>;
    const CFB = { 333: [4685522, 'Ty Simpson', 18.9], 275: [5097854, 'Lance Mason', 5.1] } as Record<number, [number, string, number]>;
    const line = (text: string) => new RegExp(`<span class="d-block text-muted small" data-flag="game-story-box-line"[^>]*>${text}</span>`);

    test.each([
        ['nfl', 401671789, NFL, 'Isaiah Likely', ['20/28, 291 yds, 1 TD, 1 INT', '9 rec, 111 yds, 1 TD']],
        ['cfb', 401752696, CFB, 'Ty Simpson', ['24/29, 382 yds, 4 TD, 0 INT', '2 rec, 30 yds, 0 TD']],
    ] as const)('[%s] everyone reads each top performer\'s line under the name and EPA', async (league, id, top, name, lines) => {
        const { table } = await panel(league, id, top, { preview: false });
        for (const l of lines) expect(table).toMatch(line(l));
        expect(table).toContain(name);
        expect(table.match(/ EPA</g)).toHaveLength(2);
    }, 60_000);

    test('off, or with no ESPN box, the panel prints the name and EPA alone', async () => {
        // astro numbers its islands at random
        const plain = (h: string) => h.replace(/ uid="[^"]*"/g, '');
        const anon = await panel('nfl', 401671789, NFL, { preview: false, flags: { 'game-story-box-line': false } });
        expect(anon.html).not.toContain('game-story-box-line');
        expect(anon.table).toMatch(/Patrick Mahomes\s*<span class="text-muted"[^>]*>12\.1 EPA<\/span><\/td>/);
        // no ESPN box: the flag on renders the same bytes as the flag off
        const on = await panel('nfl', 401671789, NFL, { noBox: true });
        const off = await panel('nfl', 401671789, NFL, { noBox: true, flags: { 'game-story-box-line': false } });
        expect(plain(on.html)).toBe(plain(off.html));
        const admin = await panel('nfl', 401671789, NFL, { flags: { 'game-story-box-line': false } });
        expect(admin.html).not.toContain('data-flag="game-story-box-line"');
        expect(plain(admin.table)).toBe(plain(anon.table));
    }, 120_000);
});
