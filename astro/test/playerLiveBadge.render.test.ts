import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { CURRENT_YEAR } from '../src/utils/constants';
import { badgeText, qaBadge } from '../src/utils/liveQa';

// The live badge and the QA badge on the player game log (plan P5, marker 7).
//
// They are two different claims with two different audiences (review on #268):
// "this game is being played" is public and generic, and anything about the
// payload's soundness is admin detail. A preview-cookie holder is not an admin.
//
// The `qa` shapes below are the ones GOP #265 actually produces -- copied from
// its `python/tests/test_qa.py` cases and `docs/qa-payload.md` -- INCLUDING the
// two that carry no verdict, because #265 is not merged into this branch's base:
// production answers `/process` with no `qa` key at all today, and the block is
// documented to be `null` on a pin without `sportsdataverse.validation`. Neither
// may read as "clean", and neither may cost the row.

const cfb = JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url)).toString());

/** the gate spoke, the source was a fallback, and the live rules saw one anomaly */
const QA_FULL = {
    ok: false,
    n_errors: 2,
    n_warnings: 1,
    top_rules: [
        { rule: 'ep.ep_range', n: 9, severity: 'error' },
        { rule: 'score.monotone', n: 3, severity: 'error' },
        { rule: 'wp.wpa_sums_to_result', n: 1, severity: 'warn' },
    ],
    contract_ok: false,
    gop_ok: false,
    provenance: { source: 'shield', requested: 'shield', fallback_used: true, sdv_version: '0.1.4', sdv_sha: '7be22b5a' },
    live: {
        ok: true,
        findings: [],
        anomalies: [{ rule: 'live.prefix_dropped', n: 29, sample: '40186653299', severity: 'warn' }],
        polls: 7,
        since: '2026-09-19T18:02:11+00:00',
    },
};

/** the deployed pin has no validation package: the gate is silent, the live rules still answer */
const QA_NO_GATE = {
    ok: true,
    n_errors: null,
    n_warnings: null,
    top_rules: [],
    contract_ok: null,
    gop_ok: null,
    provenance: { source: 'espn', requested: null, fallback_used: false, sdv_version: '0.1.4', sdv_sha: '7be22b5a' },
    live: { ok: true, findings: [], anomalies: [], polls: 1, since: '2026-09-19T18:02:11+00:00' },
};

const LIVE_ID = String(cfb.games.data[0].game_id);
// the game log, moved onto the current season -- only a current-season page can
// have a game in progress, and the guard that says so is the one being tested
const games = cfb.games.data.map((g: any, i: number) => (i === 0
    ? { ...g, season: CURRENT_YEAR, result: null, team_score: 14, opponent_score: 10 }
    : { ...g, season: CURRENT_YEAR }));
const identity = { ...cfb.identity, seasons: [CURRENT_YEAR], latest_season: CURRENT_YEAR };

/**
 * The in-progress game that prompted the review: the DB holds processed finals,
 * so the game the player is in RIGHT NOW is not in his log at all and a badge
 * on the rows that are could never fire. This is the shape the scoreboard hands
 * over for one (the live game was Aaron Philo's, athlete 5132812, event
 * 401856687); the competitors are the fixture player's team and an opponent.
 */
const LIVE_EVENT = {
    id: '401856687',
    date: `${CURRENT_YEAR}-09-20T23:30:00Z`,
    season: { year: CURRENT_YEAR, type: 2 },
    week: { number: 4 },
    competitions: [{
        date: `${CURRENT_YEAR}-09-20T23:30:00Z`,
        status: { type: { state: 'in', name: 'STATUS_IN_PROGRESS', completed: false } },
        competitors: [
            { homeAway: 'home', score: '17', team: { id: '183', displayName: 'Syracuse Orange', shortDisplayName: 'Syracuse' } },
            { homeAway: 'away', score: '14', team: { id: '52', displayName: 'Florida State Seminoles', shortDisplayName: 'Florida State' } },
        ],
    }],
};
/** the same event, finished -- ESPN's own word for it */
const FINAL_EVENT = {
    ...LIVE_EVENT,
    competitions: [{
        ...LIVE_EVENT.competitions[0],
        status: { type: { state: 'post', name: 'STATUS_FINAL', completed: true } },
    }],
};

/** what the mocked hops answer; each test sets the two lines it cares about */
const world: { live: string[], board: any[], payload: any, fail: boolean } =
    { live: [], board: [], payload: {}, fail: false };
const processed = vi.fn();

// No live Data API (test/helpers/networkGuard.ts): the reads left unmocked, the /v1/meta
// ingest stamp among them, get an empty answer and stay on their unversioned keys.
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerPage: async () => undefined, // the separate reads below answer
    retrievePlayer: async () => identity,
    retrievePlayerSeasons: async () => cfb.seasons.data,
    retrievePlayerGames: async () => games,
    retrievePlayerSplits: async () => cfb.splits.data,
    retrieveNflEspnGameIds: async () => ({}),
    retrieveTeamSummaries: async () => [],
    resolveEspnAthleteId: async () => null,
    // no percentile distribution for the season (the route's 404): the tables render unshaded
    retrievePlayerGamePercentiles: async () => ({}),
    retrievePlayerSplitPercentiles: async () => ({}),
}));
const scoreboardCalls: unknown[][] = [];
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    getCurrentScoreboard: async (...args: unknown[]) => {
        scoreboardCalls.push(args);
        return [
            ...world.live.map((id) => ({
                id, competitions: [{ status: { type: { state: 'in', name: 'STATUS_IN_PROGRESS', completed: false } } }],
            })),
            ...world.board,
        ];
    },
}));
vi.mock('../src/resources/python', async (orig) => ({
    ...(await orig<typeof import('../src/resources/python')>()),
    retrieveProcessedGame: (...args: unknown[]) => {
        processed(...args);
        return world.fail ? Promise.reject(new Error('502 from the processor')) : Promise.resolve(world.payload);
    },
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => {
    world.live = [];
    world.board = [];
    world.payload = {};
    world.fail = false;
    processed.mockClear();
    scoreboardCalls.length = 0;
});

async function renderPage(locals: Record<string, unknown> = {}): Promise<string> {
    const { default: Page } = await import('../src/pages/players/[id].astro');
    return container.renderToString(Page, {
        params: { id: '4433971' },
        request: new Request(`https://gameonpaper.com/players/4433971?season=${CURRENT_YEAR}`),
        locals: { preview: true, ...locals } as any,
    });
}

/**
 * Each game's Performance cell flex row, exactly as it renders: week, result,
 * score, the badges, then `at`/`vs` and the opponent (#270's layout). A badge
 * anywhere else in the row -- its own cell, the stat line -- is not in here.
 */
const perfRows = (html: string): string[] =>
    [...html.split('id="player-game-log"')[1].split('</table>')[0]
        .matchAll(/<td class="text-left text-nowrap align-middle" colspan="1"><div class="d-flex align-items-center gap-1">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
const LIVE = '<span class="badge bg-danger align-middle" title="This game is in progress">Live</span>';
const QA_TITLE = 'Served: shield (fallback), QA 2 errors, 1 warning, 1 anomaly: ep.ep_range×9, score.monotone×3, wp.wpa_sums_to_result×1';
const QA = `<span class="badge bg-secondary align-middle" title="${QA_TITLE}" data-badge="live-qa">QA</span>`;
/** the at/vs span that opens the opponent: the badges sit before it, right after the score */
const OPP = '<span class="text-muted">';

describe('the badge copy, over the shapes #265 produces', () => {
    test('a full block: served source, fallback flag, verdict and anomaly count', () => {
        const b = qaBadge({ qa: QA_FULL } as any);
        expect(b).toMatchObject({ source: 'shield', fallback: true, verdict: '2 errors, 1 warning', anomalies: 1 });
        expect(badgeText(b)).toBe('Served: shield (fallback), QA 2 errors, 1 warning, 1 anomaly');
        // the admin detail is #263's vocabulary: rule x rows, errors first
        expect(b.rules).toBe('ep.ep_range×9, score.monotone×3, wp.wpa_sums_to_result×1');
    });

    test('a silent gate still carries the live verdict, and counts nothing it did not count', () => {
        const b = qaBadge({ qa: QA_NO_GATE } as any);
        expect(badgeText(b)).toBe('Served: espn, QA ok');
        expect(b.rules).toBe('');
    });

    test('a live error tier reads as not ok even when the gate counted nothing', () => {
        const qa = { ...QA_NO_GATE, ok: false, live: { ...QA_NO_GATE.live, ok: false, findings: [{ rule: 'live.phase_order', n: 1 }] } };
        expect(badgeText(qaBadge({ qa } as any))).toBe('Served: espn, QA not ok');
    });

    test('`qa: null` and an absent `qa` both read as the source alone -- never as clean', () => {
        for (const payload of [{ qa: null }, {}]) {
            const b = qaBadge(payload as any);
            expect(b.verdict).toBeNull();
            expect(badgeText(b)).toBe('Served: espn');
        }
    });
});

describe('the live badge is public and generic', () => {
    test('an in-progress game gets the Live pill; every other row is untouched', async () => {
        world.live = [LIVE_ID];
        world.payload = { qa: QA_FULL };
        const html = await renderPage();
        const rows = perfRows(html);
        // in the Performance cell's own flex row, right after the score and before
        // the opponent -- on the text's line, not a cell of its own (#268 on #270)
        expect(rows[0]).toContain(`14-10${LIVE}${OPP}`);
        // a final row is the result, the score and nothing else
        expect(rows[1]).toMatch(/^Week 2 -<span class="hulk-text-green">W<\/span> 31-28<span class="text-muted">vs<\/span>/);
        expect(html.match(/>Live</g)).toHaveLength(1);
    }, 60_000);

    test('the live claim costs one scoreboard read and NO processing run', async () => {
        // The public reader is shown nothing from the payload, so the payload is
        // never fetched: the split is a real saving, not just a hidden element.
        world.live = [LIVE_ID];
        world.payload = { qa: QA_FULL };
        const html = await renderPage();
        expect(html).toContain('>Live<');
        expect(processed).not.toHaveBeenCalled();
    }, 60_000);

    test('nothing live: the page is byte-identical, and nothing is processed', async () => {
        const html = await renderPage();
        expect(html).not.toContain('>Live<');
        expect(processed).not.toHaveBeenCalled();
        // a game with no result is its score alone -- a dash says nothing (review on #268)
        expect(perfRows(html)[0]).toMatch(/^Week 1 - 14-10<span class="text-muted">/);
        expect(perfRows(html)[1]).toMatch(/^Week 2 -<span class="hulk-text-green">W<\/span> 31-28<span class="text-muted">vs<\/span>/);
    }, 60_000);
});

describe('the game being played right now is not in the log, so it is put there', () => {
    /** the `<tr>` blocks of the game log, header dropped */
    const logRows = (html: string): string[] =>
        html.split('id="player-game-log"')[1].split('</table>')[0].split('<tr').slice(2);

    test('an in-progress game for his team becomes the LAST row, with the Live badge', async () => {
        world.board = [LIVE_EVENT];
        const html = await renderPage();
        const rows = logRows(html);
        // the log reads chronologically forwards, so the game being played right now
        // is the most recent one and sits at the bottom of it (review on #268)
        const live = rows[rows.length - 1];
        expect(live).toContain('data-live-row="true"');
        expect(rows.filter((r) => r.includes('data-live-row')).length).toBe(1);
        expect(rows.length).toBe(games.length + 1);
        // a link to the game page, and the Performance line: its (regular-season)
        // week, the live score, the Live pill, then the opponent -- and no stat line
        expect(live).toContain('href="/game/401856687"');
        const perf = perfRows(html).at(-1)!;
        expect(perf).toMatch(new RegExp(`^Week 4 - 17-14${LIVE}${OPP}vs</span>`));
        expect(perf).toContain('Florida State');
        expect(live).not.toContain('d-block text-muted small');
        // nothing of it has been processed, so every stat cell is an em dash: plays and
        // the three shaded metrics
        const cells = [...live.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]*>/g, '').trim());
        expect(cells).toHaveLength(6);
        expect(cells.slice(-4)).toEqual(['—', '—', '—', '—']);
        // and a stored row is untouched by any of it
        expect(rows[0]).not.toContain('data-live-row');
        expect(perfRows(html)[1]).toContain('<span class="hulk-text-green">W</span> 31-28<span class="text-muted">');
    }, 60_000);

    test('a finished game is left to the processor: no synthetic row', async () => {
        // ESPN says `post`, so the DB will carry it within the hour; inventing a
        // row for it would duplicate that one and claim numbers nobody computed.
        world.board = [FINAL_EVENT];
        const html = await renderPage();
        expect(html).not.toContain('data-live-row');
        expect(html).not.toContain('>Live<');
        expect(logRows(html).length).toBe(games.length);
    }, 60_000);

    test('an in-progress game neither of his teams is in produces nothing', async () => {
        const { liveGameRow } = await import('../src/utils/liveQa');
        expect(liveGameRow(LIVE_EVENT as any, new Set(['99']), 'cfb')).toBeNull();
        expect(liveGameRow(LIVE_EVENT as any, new Set(['183']), 'cfb')).toMatchObject({
            game_id: '401856687', opponent_id: '52', opponent: 'Florida State',
            home_away: 'home', team_score: 17, opponent_score: 14, result: null,
        });
    });

    test('the NFL synthetic row names its opponent the way the API rows do: an abbreviation', async () => {
        // `test/fixtures/player-nfl-*.json` rows carry `opponent: "LAC"`, not
        // "Chargers" or "LA Chargers" -- `shortDisplayName` would print the latter
        // and read as a different team on the same page (review on #268).
        const { liveGameRow } = await import('../src/utils/liveQa');
        const nflEvent = { ...LIVE_EVENT, competitions: [{
            ...LIVE_EVENT.competitions[0],
            competitors: [
                { homeAway: 'home', score: '17', team: { id: '183', abbreviation: 'SYR', displayName: 'Syracuse Orange', shortDisplayName: 'Syracuse' } },
                { homeAway: 'away', score: '14', team: { id: '52', abbreviation: 'FSU', displayName: 'Florida State Seminoles', shortDisplayName: 'Florida State' } },
            ],
        }] };
        expect(liveGameRow(nflEvent as any, new Set(['183']), 'nfl')).toMatchObject({ opponent: 'FSU' });
        // CFB keeps the short display name, exactly as its own fixture rows do
        expect(liveGameRow(nflEvent as any, new Set(['183']), 'cfb')).toMatchObject({ opponent: 'Florida State' });
    });

    test('an admin gets the QA verdict on the synthetic row too', async () => {
        world.board = [LIVE_EVENT];
        world.payload = { qa: QA_FULL };
        const html = await renderPage({ adminAuthed: true });
        expect(perfRows(html).at(-1)).toContain(`17-14${LIVE}${QA}${OPP}`);
        expect(processed.mock.calls[0][0]).toBe('401856687');
    }, 60_000);
});

describe('the scoreboard KV entry gets warmed for every league', () => {
    // worker.ts's cron only ever calls `getCurrentScoreboard(false, true)`,
    // which warms the DEFAULT league ('cfb'). Nothing else wrote to
    // `scoreboard:nfl` before this fix, so an NFL player page in season fetched
    // ESPN directly on every render (review on #268). The fix is in the shared
    // `livePlayerGames` read, so it covers every league that calls it, not just
    // NFL -- this asserts the seam directly: the call this function itself
    // makes to `getCurrentScoreboard`, not the network behaviour behind it.
    test('the read asks for a write-back, not just a read, for the NFL league', async () => {
        const { livePlayerGames } = await import('../src/utils/liveQa');
        await livePlayerGames(games, {}, ['183'], CURRENT_YEAR, 'nfl', false);
        expect(scoreboardCalls.at(-1)).toEqual([true, true, 'nfl']);
    });

    test('the CFB read still writes back too', async () => {
        const { livePlayerGames } = await import('../src/utils/liveQa');
        await livePlayerGames(games, {}, ['183'], CURRENT_YEAR, 'cfb', false);
        expect(scoreboardCalls.at(-1)).toEqual([true, true, 'cfb']);
    });
});

describe('the dedup guard: a board event already in the log is never duplicated', () => {
    // `!logged.has` in `livePlayerGames` is what stops this: without it, a game
    // that both HAS a stored row (the API's own, final) and is still on the
    // live scoreboard (a delayed status flip, a re-poll) would get a second,
    // synthetic row for the same `game_id`.
    test('a CFB board event for an already-logged game produces no extra row', async () => {
        const { livePlayerGames } = await import('../src/utils/liveQa');
        // games[1]'s real game_id/team_id, reused as the board event's id and
        // one of its competitors -- the guard has to see this id as "logged"
        const loggedId = String(games[1].game_id);
        const dupEvent = {
            ...LIVE_EVENT,
            id: loggedId,
            competitions: [{
                ...LIVE_EVENT.competitions[0],
                competitors: [
                    { homeAway: 'home', score: '17', team: { id: '183', displayName: 'Syracuse Orange', shortDisplayName: 'Syracuse' } },
                    { homeAway: 'away', score: '14', team: { id: '999', displayName: 'Nobody', shortDisplayName: 'Nobody' } },
                ],
            }],
        };
        world.board = [dupEvent];
        const deduped = await livePlayerGames(games, {}, ['183'], CURRENT_YEAR, 'cfb', false);
        expect(deduped.games.length).toBe(games.length);
        expect(deduped.games.some((g: any) => g.from_scoreboard)).toBe(false);
    });

    test('the same dedup holds for an NFL game reached through the espnGameIds crosswalk', async () => {
        // players.ts:179-183 -- the NFL log keys on nflverse ids, resolved to an
        // ESPN event id through `espnGameIds`; the guard has to dedup on the
        // RESOLVED id, not the nflverse one, or every NFL crosswalk game would
        // duplicate whenever it was also on the live board.
        const { livePlayerGames } = await import('../src/utils/liveQa');
        const nflverseId = '2024_04_SYR_FSU';
        const espnId = '401635534';
        const nflGames = [{ game_id: nflverseId, team_id: '183' }] as any[];
        const espnGameIds = { [nflverseId]: espnId };
        world.board = [{
            ...LIVE_EVENT,
            id: espnId,
            competitions: [{
                ...LIVE_EVENT.competitions[0],
                competitors: [
                    { homeAway: 'home', score: '17', team: { id: '183', abbreviation: 'SYR' } },
                    { homeAway: 'away', score: '14', team: { id: '999', abbreviation: 'NA' } },
                ],
            }],
        }];
        const deduped = await livePlayerGames(nflGames, espnGameIds, ['183'], CURRENT_YEAR, 'nfl', false);
        expect(deduped.games.length).toBe(1);
        expect(deduped.games.some((g: any) => g.from_scoreboard)).toBe(false);
    });
});

describe('the QA badge is admin only', () => {
    test('a reader is shown nothing about the payload, however bad it is', async () => {
        world.live = [LIVE_ID];
        world.payload = { qa: QA_FULL };
        const reader = await renderPage();
        expect(reader).toContain('>Live<');
        for (const leak of ['data-badge="live-qa"', 'Served:', 'QA ', 'shield', 'ep.ep_range', 'anomaly']) {
            expect(reader, leak).not.toContain(leak);
        }
    }, 60_000);

    test('a preview-cookie holder is not an admin', async () => {
        // renderPage always passes `preview: true` -- the pages are behind the
        // flag -- so this is the distinction that matters in practice.
        world.live = [LIVE_ID];
        world.payload = { qa: QA_FULL };
        expect(await renderPage({ preview: true })).not.toContain('data-badge="live-qa"');
    }, 60_000);

    test('an admin gets the source, the verdict and the rule list', async () => {
        world.live = [LIVE_ID];
        world.payload = { qa: QA_FULL };
        const admin = await renderPage({ adminAuthed: true });
        // the whole verdict is HOVER copy on the pill, never a line in the row, and
        // the pill sits beside Live: after the score, before the opponent
        expect(perfRows(admin)[0]).toContain(`14-10${LIVE}${QA}${OPP}`);
        expect(admin).not.toContain('>Served:');
        // ...through the game page's own path, on its own cache key: one call, the live game's
        expect(processed).toHaveBeenCalledTimes(1);
        expect(processed.mock.calls[0][0]).toBe(LIVE_ID);
    }, 60_000);

    test('the log itself hides a verdict it is handed from a non-admin', async () => {
        // The page only fetches the payload for an admin, so a page render cannot
        // tell whether the log would ALSO hide one it was given: this is the
        // component's own gate, the one any other caller of the log leans on.
        const { default: Log } = await import('../src/components/player/PlayerGameLog.astro');
        const live = { [LIVE_ID]: { live: true as const, qa: qaBadge({ qa: QA_FULL } as any) } };
        const render = (locals: Record<string, unknown>) =>
            container.renderToString(Log, { props: { games, live }, locals: locals as any });
        const reader = perfRows(await render({ preview: true }));
        expect(reader[0]).toContain(`14-10${LIVE}${OPP}`);
        expect(reader.join('')).not.toContain('data-badge="live-qa"');
        expect(perfRows(await render({ adminAuthed: true }))[0]).toContain(`14-10${LIVE}${QA}${OPP}`);
    }, 60_000);

    test('no `qa` block: the source alone, and no verdict invented', async () => {
        world.live = [LIVE_ID];
        world.payload = { qa: null };
        const admin = await renderPage({ adminAuthed: true });
        expect(admin).toContain('title="Served: espn"');
        expect(admin).not.toContain('QA ok');
    }, 60_000);

    test('the payload is unavailable: the row keeps its Live pill and gains nothing else', async () => {
        world.live = [LIVE_ID];
        world.fail = true;
        const html = await renderPage({ adminAuthed: true });
        expect(html).not.toContain('data-badge="live-qa"');
        expect(perfRows(html)[0]).toContain(`14-10${LIVE}${OPP}`);
    }, 60_000);
});

describe('an admin render never enters Workers Caching', () => {
    // A HIT never runs the middleware, so an admin variant in Workers Caching
    // would serve the QA detail to everyone -- the bug reviewed on #213. The
    // header is not the control that matters against Cloudflare's cache
    // provider: `cache.set(false)` is what stops `Cloudflare-CDN-Cache-Control`
    // from being written, so the spy is the real assertion (review on #268).
    test('withPreviewCacheGuard opts an admin-authed response out', async () => {
        const { withPreviewCacheGuard } = await import('../src/middleware');
        const cacheSet = vi.fn();
        const ctx: any = { request: new Request('https://gameonpaper.com/players/4433971'), locals: { adminAuthed: true }, cache: { set: cacheSet } };
        const res = withPreviewCacheGuard(ctx, new Response('ok'));
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(cacheSet).toHaveBeenCalledWith(false);
    });

    test('a non-admin, non-preview response is left alone', async () => {
        const { withPreviewCacheGuard } = await import('../src/middleware');
        const cacheSet = vi.fn();
        const ctx: any = { request: new Request('https://gameonpaper.com/players/4433971'), locals: {}, cache: { set: cacheSet } };
        const res = withPreviewCacheGuard(ctx, new Response('ok'));
        expect(res.headers.get('Cache-Control')).not.toBe('no-store');
        expect(cacheSet).not.toHaveBeenCalledWith(false);
    });
});
