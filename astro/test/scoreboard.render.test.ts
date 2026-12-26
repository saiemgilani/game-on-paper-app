import { renderLocals } from './helpers/renderLocals';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';

// The compact scoreboard rows ('scoreboard-compact' flag, now 'on') render for
// every viewer and stay entirely absent when the flag is overridden off.

function competitor(id: string, abbr: string, score: string, rank = 99) {
    return {
        id,
        score,
        team: { id, abbreviation: abbr, conferenceId: '8', color: 'ba0c2f', location: `${abbr} State` },
        curatedRank: { current: rank },
        records: [],
    };
}

function tbdCompetitor() {
    return {
        id: '0',
        score: '0',
        team: { id: '0', abbreviation: 'TBD', location: 'TBD', conferenceId: '0' },
        curatedRank: { current: 99 },
        records: [],
    };
}

function championshipEvent(id: string) {
    // conference championship placeholder: TBD vs TBD, no announced kickoff
    const status = {
        period: 0, clock: 0,
        type: { id: '1', name: 'STATUS_SCHEDULED', completed: false, detail: 'Sat, December 5th TBD', shortDetail: '12/5 - TBD' },
    };
    return {
        id,
        date: '2026-12-05T05:00Z',
        status,
        competitions: [{
            id,
            date: '2026-12-05T05:00Z',
            status,
            timeValid: false,
            notes: [{ type: 'event', headline: 'SEC Championship Game' }],
            competitors: [tbdCompetitor(), tbdCompetitor()],
        }],
    };
}

function gameEvent(id: string, opts: { completed: boolean; live?: boolean; ballTeamId?: string }) {
    const status = opts.live
        ? {
            period: 3,
            clock: 512,
            type: { id: '2', name: 'STATUS_IN_PROGRESS', completed: false, detail: '8:32 - 3rd', shortDetail: '8:32 - 3rd' },
        }
        : {
            period: opts.completed ? 4 : 0,
            clock: 0,
            type: {
                id: opts.completed ? '3' : '1',
                name: opts.completed ? 'STATUS_FINAL' : 'STATUS_SCHEDULED',
                completed: opts.completed,
                detail: opts.completed ? 'Final' : 'Sat, September 6th at 7:30 PM EDT',
                shortDetail: opts.completed ? 'Final' : '9/6 - 7:30 PM EDT',
            },
        };
    return {
        id,
        date: '2026-09-06T23:30Z',
        status,
        competitions: [{
            id,
            date: '2026-09-06T23:30Z',
            status,
            notes: [],
            // ids chosen off the MEME_LIST (61 = UGA renders lowercased on purpose)
            competitors: [competitor('333', 'ALA', '24', 5), competitor('2', 'AUB', '17')],
            // the live game: ALA has the ball in the red zone
            ...(opts.live ? { situation: { lastPlay: { end: { team: { id: opts.ballTeamId ?? '333' } } }, isRedZone: opts.ballTeamId == null } } : {}),
        }],
    };
}

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function render(locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: {
            season: 2026, week: 2, isScoreboard: true,
            games: [gameEvent('401', { completed: true }), gameEvent('402', { completed: false }), gameEvent('403', { completed: false, live: true }), championshipEvent('404')],
        },
        request: new Request('https://gameonpaper.com/'),
        locals: renderLocals(locals),
    });
}

describe('the compact scoreboard rows are flag-gated (on for everyone)', () => {
    test('flag on: banner rows under a kickoff-time header, card grid demoted to md+', async () => {
        const html = await render({ preview: true, flagOverrides: { 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false } });
        expect(html).toContain('game-compact-list');
        const rows = [...html.matchAll(/class="game-banner[" ]/g)];
        expect(rows).toHaveLength(4);
        // slots are keyed by ET day + time; the fixture spans two dates, so
        // labels carry the day prefix and the headers carry data-gb-fmt so the
        // localization script keeps the date in its rewrite (CodeRabbit: two
        // Saturdays sharing "12:00 PM" must not merge under one header)
        // (the live game, 403, leads in its own undated "Live now" slot: test/scoreboardLivePhone.render.test.ts)
        const slots = [...html.matchAll(/class="gb-slot[^"]*"[^>]*>\s*([^<]+)</g)].map((m) => m[1].trim());
        expect(slots).toHaveLength(3);
        expect(slots[0]).toBe('Live now');
        expect(slots[1]).toMatch(/^\w+, 9\/6 - 7:30 PM ET$/);
        expect(slots[2]).toMatch(/^\w+, 12\/5 - Time TBD$/);
        expect(html).toMatch(/data-gb-utc="2026-09-06T23:30Z"[^>]*data-gb-fmt="datetime"/);
        // Option E: abbreviations with the rank AHEAD of the abbr on BOTH
        // sides (the banner list section only -- the md+ card grid also
        // renders ranks, differently)
        const banners = html.slice(html.indexOf('game-compact-list'), html.indexOf('class="row mb-3'));
        // rank lives INSIDE the abbr span so both share a text baseline
        expect(banners).toMatch(/gb-abbr[^>]*><span class="gb-rank text-muted">#5<\/span> ALA</);
        // completed: winner fw-bold, loser opacity-50 (TeamRow semantics),
        // never both; live/scheduled mark nobody
        expect(banners).toMatch(/gb-pts opacity-50">17</);
        expect(banners).toMatch(/gb-pts fw-bold">24</);
        expect(banners).not.toMatch(/fw-bold opacity-50/);
        // scheduled game: ET kickoff server-rendered as the no-JS fallback,
        // with data-gb-utc for the single localization script (no islands)
        expect(html).toMatch(/data-gb-utc="2026-09-06T23:30Z"[^>]*>7:30 PM EDT</);
        expect(html).toMatch(/gb-slot[^>]*data-gb-utc=/);
        expect([...html.matchAll(/data-gb-utc="/g)].length).toBe(2); // header + 1 scheduled game (live/final carry none)
        // live game: possession dot inside the abbreviation of the team with the ball,
        // red variant in the red zone
        const liveCard = html.slice(html.indexOf('/game/403'));
        expect(liveCard.slice(0, liveCard.indexOf('</a>'))).toMatch(/class="gb-ball [^"]*gb-ball-rz"/);
        expect(liveCard).toContain('8:32 - 3rd');
        // championship placeholder: default shield (no broken 500/0.png), note
        // line, TBD status, and NO data-gb-utc anywhere (its date is a
        // placeholder midnight the localization script must not "fix"; the
        // Time TBD slot header carries none either)
        const champCard = html.slice(html.indexOf('/game/404'));
        const champA = champCard.slice(0, champCard.indexOf('</a>'));
        expect(champA).toContain('default-team-logo-500.png');
        expect(champA).not.toContain('/500/0.png');
        expect(champA).toContain('SEC Championship Game');
        // gold championship treatment on the card and the note line
        expect(html.slice(0, html.indexOf('/game/404')).slice(-400) + champA).toContain('outline-championship');
        expect(champA).toContain('text-championship');
        expect(champA).toContain('gb-note');
        expect(champA).not.toContain('data-gb-utc');
        // the DESKTOP CARD GRID gets the same treatment (GameThumb/TeamRow):
        // TBD detail text instead of a LocalDate island on the placeholder
        // midnight, the note headline, the gold class, and shield logos --
        // no broken /500/0.png anywhere on the page
        const grid = html.slice(html.indexOf('class="row mb-3'));
        expect(grid).toContain('Sat, December 5th TBD');
        expect(grid).toContain('SEC Championship Game');
        expect(grid).toContain('text-championship');
        expect(html).not.toContain('/500/0.png');
        expect(html).toContain("querySelectorAll('[data-gb-utc]')");
        // the card grid is still there for md+, hidden on phones
        expect(html).toMatch(/class="row mb-3 d-none d-md-flex"/);
    });

    test('the public viewer gets the compact rows; flag off (override), no trace of the compact variant', async () => {
        const pub = await render({});
        expect(pub).toContain('game-compact-list');
        expect([...pub.matchAll(/class="game-banner[" ]/g)]).toHaveLength(4);
        expect(pub).toMatch(/class="row mb-3 d-none d-md-flex"/);
        const html = await render({ flagOverrides: { 'scoreboard-compact': false } });
        expect(html).not.toContain('game-compact');
        expect(html).not.toContain('game-banner');
        expect(html).not.toContain('d-none d-md-flex');
    });
});

// Launch condition for 'scoreboard-compact' (Akshay, sign-off ledger): the
// possession marker sits on the row's interior, facing the score. Akshay's
// #356 review: it belongs inside the abbreviation, not beside the logo -- so
// the dot lives in the .gb-abbr span (after the away abbr, ahead of the home
// rank and abbr), the desktop TeamRow's "ABBR dot" mirrored.
describe('the compact row possession marker', () => {
    async function row(ballTeamId: string, unrankedHome = false) {
        const game = gameEvent('403', { completed: false, live: true, ballTeamId });
        if (unrankedHome) game.competitions[0].competitors[0].curatedRank.current = 99;
        const { default: GameCompactRow } = await import('../src/components/schedule/GameCompactRow.astro');
        return container.renderToString(GameCompactRow, {
            props: { game },
            request: new Request('https://gameonpaper.com/'),
            locals: renderLocals({ preview: true }),
        });
    }
    // competitors[0] is home (ALA, 333, ranked #5), competitors[1] away (AUB,
    // 2, unranked); the hidden text names the team, so a screen reader hears
    // who has the ball
    const dot = (abbr: string, margin: string) => String.raw`<span class="gb-ball ${margin}[^"]*"><span class="visually-hidden">${abbr} has the ball</span></span>`;
    // every logo wrapper's contents: the logo <img> and nothing else
    const logoWrappers = (html: string) => [...html.matchAll(/<span class="gb-logo[^"]*">([\s\S]*?)<\/span>/g)].map((m) => m[1]);

    test('away team with the ball: the dot is inside the away abbreviation, after it', async () => {
        const html = await row('2');
        expect([...html.matchAll(/class="gb-ball/g)]).toHaveLength(1);
        expect(html).toMatch(new RegExp(String.raw`<span class="gb-abbr[^"]*">\s*AUB` + dot('AUB', 'ms-1') + String.raw`</span>`));
        // not beside the logo: neither logo wrapper holds a dot
        const logos = logoWrappers(html);
        expect(logos).toHaveLength(2);
        for (const inner of logos) expect(inner).not.toContain('gb-ball');
        // outside the red zone the dot is the primary (not danger) variant
        expect(html).not.toContain('gb-ball-rz');
    });

    test('home team with the ball: the dot is inside the home abbreviation, ahead of the rank', async () => {
        const html = await row('333');
        expect([...html.matchAll(/class="gb-ball/g)]).toHaveLength(1);
        expect(html).toMatch(new RegExp(String.raw`<span class="gb-abbr[^"]*">` + dot('ALA', 'me-1') + String.raw`<span class="gb-rank text-muted">#5</span> ALA</span>`));
        const logos = logoWrappers(html);
        expect(logos).toHaveLength(2);
        for (const inner of logos) expect(inner).not.toContain('gb-ball');
    });

    test('an unranked home team: the dot sits right against the abbr, no stray space', async () => {
        const html = await row('333', true);
        expect(html).toMatch(new RegExp(String.raw`<span class="gb-abbr[^"]*">` + dot('ALA', 'me-1') + 'ALA</span>'));
    });

    test('the dot is inline in the abbreviation text instead of overlaying the logo corner', () => {
        const css = readFileSync(new URL('../public/assets/css/index.css', import.meta.url), 'utf8');
        const rule = (sel: string) => {
            const at = css.indexOf(sel + ' {');
            return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
        };
        const ball = rule('.game-banner .gb-ball');
        expect(ball).not.toBe('');
        expect(ball).not.toMatch(/position:\s*absolute/);
        expect(ball).toMatch(/display:\s*inline-block/);
        expect(rule('.game-banner .gb-logo')).toMatch(/display:\s*flex/);
        // the logo is what gives way when a double-ranked side carries the dot
        // at 320, so neither the abbr nor the dot is clipped
        expect(rule('.game-banner .gb-logo')).toMatch(/min-width:\s*0/);
        // spacing is a Bootstrap utility on the markup, not a bespoke CSS value
        // (docs/design-conventions.md: "Spacing is Bootstrap utilities only")
        expect(rule('.game-banner .gb-logo')).not.toMatch(/gap:/);
    });
});

// G12 ('spice-cues'): the spice border gets words. With the flag on, a card
// whose level draws a coloured border carries the label as text and as the
// bordered element's name, the compact row (no border) carries the text, and
// the legend reads the same SPICE_LABEL words in border order. Flag off, none
// of it renders and the legend keeps its old wording.
describe('spice cues', () => {
    // ALA (#5, home) v unranked AUB, 4th quarter, 3:00 left, 24-17: the ranked
    // upset check (3rd/4th, <= 7:30, one score) fires
    function spicedEvent(id: string) {
        const e: any = gameEvent(id, { completed: false, live: true, ballTeamId: '2' });
        e.status = { period: 4, clock: 180, type: { id: '2', name: 'STATUS_IN_PROGRESS', completed: false, detail: '3:00 - 4th', shortDetail: '3:00 - 4th' } };
        e.competitions[0].status = e.status;
        return e;
    }
    async function page(locals: Record<string, unknown>) {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        return container.renderToString(SchedulePage, {
            props: { season: 2026, week: 2, isScoreboard: true, games: [spicedEvent('405'), gameEvent('401', { completed: true })] },
            request: new Request('https://gameonpaper.com/'),
            locals: locals as any, // Locals' cfContext is a Workers runtime field the render never reads
        });
    }
    const legend = (html: string) => [...html.slice(html.indexOf('Game border color guide')).matchAll(/<li><strong>(\w+)<\/strong> - ([^<]+)<\/li>/g)].map((m) => `${m[1]} - ${m[2]}`);

    test('flag on: the spiced card names its border, the plain card does not', async () => {
        const html = await page({}) /* the public viewer */;
        const grid = html.slice(html.indexOf('class="row mb-3'));
        // (preview also turns on 'scoreboard-full-names', whose equal-height card adds flex-grow-1)
        expect(grid).toMatch(/class="row border rounded m-2 mb-4 spice-level-ranked-upset flex-grow-1" role="group" aria-label="Upset watch"/);
        // the cue is a pill filled with the border's colour, not muted text
        expect(grid).toContain('<span class="badge rounded-pill spice-cue spice-level-ranked-upset align-self-start ms-auto">Upset watch</span>');
        expect(grid).toContain('<div class="d-flex justify-content-between flex-wrap gap-2">');
        // the final game draws the gray border and carries neither cue
        expect(grid).toMatch(/class="row border rounded m-2 mb-4 spice-level-none flex-grow-1">/);
        expect([...grid.matchAll(/role="group" aria-label="/g)]).toHaveLength(1);
        expect([...grid.matchAll(/spice-cue/g)]).toHaveLength(1);
        expect(grid).not.toContain('text-muted text-nowrap ms-auto ps-2');
    });

    test('flag on: the compact row carries the words on its note line, and only the spiced row', async () => {
        const html = await page({}) /* the public viewer */;
        const rows = html.slice(html.indexOf('game-compact-list'), html.indexOf('class="row mb-3'));
        // both rows must be there, or slicing at a missing one (-1) would
        // "find" no cue and pass vacuously
        expect(rows).toContain('/game/405');
        expect(rows).toContain('/game/401');
        const spiced = rows.slice(rows.indexOf('/game/405'));
        // no border on a row: the pill's fill is the border colour's only appearance
        expect(spiced.slice(0, spiced.indexOf('</a>'))).toMatch(/<span class="gb-note small d-flex justify-content-center overflow-hidden text-muted">\s*<span class="badge rounded-pill spice-cue spice-level-ranked-upset align-self-center flex-shrink-0">Upset watch<\/span>\s*<\/span>/);
        const plain = rows.slice(rows.indexOf('/game/401'));
        expect(plain.slice(0, plain.indexOf('</a>'))).not.toContain('gb-note');
        // a row is a link whose name is its text; an aria-label would replace it
        expect(rows).not.toContain('aria-label');
    });

    async function notedRow(headline: string, locals: Record<string, unknown> = { preview: true }) {
        const { default: GameCompactRow } = await import('../src/components/schedule/GameCompactRow.astro');
        const e = spicedEvent('406');
        e.competitions[0].notes = [{ type: 'event', headline }];
        return container.renderToString(GameCompactRow, {
            props: { game: e }, request: new Request('https://gameonpaper.com/'), locals: locals as any,
        });
    }

    test('flag on: a row with an ESPN note and a cue keeps ONE note line', async () => {
        const html = await notedRow('Iron Bowl');
        expect([...html.matchAll(/class="gb-note/g)]).toHaveLength(1);
        // the cue is its own pill after an ms-2 gap, with no separator glyph
        // between note and cue
        expect(html).toMatch(/<span class="text-truncate">Iron Bowl<\/span> <span class="badge rounded-pill spice-cue spice-level-ranked-upset align-self-center flex-shrink-0 ms-2">Upset watch<\/span>/);
        expect(html).not.toMatch(/[·•]/);
    });

    // Self-review on #360: bowl games carry the longest notes, and a single
    // text-truncate line cut the cue off at 320-375px. Only the note may
    // shrink: it is the one truncating item; the cue never shrinks.
    test('flag on: a long bowl note truncates, the cue does not', async () => {
        const html = await notedRow('CFP Semifinal at the Allstate Sugar Bowl');
        const note = html.slice(html.indexOf('class="gb-note'), html.indexOf('</a>'));
        expect(note).toMatch(/^class="gb-note small d-flex justify-content-center overflow-hidden /);
        expect(note).toContain('<span class="text-truncate">CFP Semifinal at the Allstate Sugar Bowl</span>');
        expect(note).toContain('<span class="badge rounded-pill spice-cue spice-level-ranked-upset align-self-center flex-shrink-0 ms-2">Upset watch</span>');
        // nothing but the note itself truncates
        expect([...note.matchAll(/text-truncate/g)]).toHaveLength(1);
    });

    test('flag off: the note line is the original single truncating span', async () => {
        const html = await notedRow('CFP Semifinal at the Allstate Sugar Bowl', { preview: true, flagOverrides: { 'spice-cues': false, 'championship-gold-contrast': false } });
        expect(html).toContain('<span class="gb-note small text-center text-truncate text-championship">CFP Semifinal at the Allstate Sugar Bowl</span>');
        expect(html).not.toContain('Upset watch');
    });

    test('flag on: the legend reads SPICE_LABEL, in border order', async () => {
        const { SPICE_LABEL, SPICE_WHEN } = await import('../src/utils/misc');
        expect(legend(await page({}) /* the public viewer */)).toEqual([
            'Gray - normal',
            `Green - ${SPICE_LABEL['close-late']}${SPICE_WHEN['close-late']}`,
            `Yellow - ${SPICE_LABEL['ranked-upset']}`,
            `Orange - ${SPICE_LABEL['ranked-close-late']}${SPICE_WHEN['ranked-close-late']}`,
            `Red - ${SPICE_LABEL['fcs-upset']}`,
        ]);
    });

    test('flag off: no cue anywhere; the legend reads Upset watch', async () => {
        // 'spice-cues' is public ('on'): off is the admin override, for a public and a preview viewer
        for (const html of [await page({ flagOverrides: { 'spice-cues': false } }), await page({ preview: true, flagOverrides: { 'spice-cues': false } })]) {
            expect(html).toContain('spice-level-ranked-upset'); // the border itself is public
            expect(html).not.toContain('aria-label="Upset watch"');
            expect(html).not.toContain('>Upset watch</span>');
            expect(html).not.toContain('spice-cue');
            expect(legend(html)).toEqual([
                'Gray - normal',
                'Green - Close game late: the last 8:00 of the 4th quarter or overtime, within 16 points (two scores);'
                    + ' inside the last 2:00, within 8 (one score); inside the last 1:00, or in a college overtime, within 7',
                'Yellow - Upset watch',
                'Orange - Ranked Opponents + close game late: the same, in the 4th quarter with 1:00 or more left;'
                    + ' inside the last 1:00, and in overtime, the Green rule applies',
                'Red - FCS Upset',
            ]);
        }
    });
});

// Design review ('spice-cues'): the cue had never been rendered with real content, because every
// fixture game is a Final and calculateSpiceLevel returns BELL (no cue) for a Final. These games are
// the real ESPN week-13 scoreboard (fixtures/cfb/scoreboard-2026-w13.json) with only their status
// fields turned live: 3:00 left in the 4th, scores as ESPN recorded them.
describe('spice cues on a live real-ESPN scoreboard', () => {
    function w13Events(): any[] {
        return JSON.parse(readFileSync(new URL('./fixtures/cfb/scoreboard-2026-w13.json', import.meta.url), 'utf8')).content.sbData.events;
    }
    // the event and its competition carry the status separately; both are edited, nothing else is
    function liveFromFixture(event: any, period: number, clock: number) {
        const e = structuredClone(event);
        const detail = `${Math.floor(clock / 60)}:${String(clock % 60).padStart(2, '0')} - ${['1st', '2nd', '3rd', '4th'][period - 1] ?? 'OT'}`;
        const { altDetail: _final, ...type } = e.status.type;
        const status = {
            ...e.status, period, clock, displayClock: detail.split(' - ')[0],
            type: { ...type, id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', description: 'In Progress', completed: false, detail, shortDetail: detail },
        };
        e.status = status;
        e.competitions[0].status = status;
        return e;
    }
    // BGSU 13 - MASS 16 (both unranked) is Close late; #12 Oregon 27 - #24 Washington 33 is Ranked, close
    // late; FIU 28 - SHSU 16 stays Final, the no-cue control
    function liveGames() {
        return w13Events().map((e) => (e.id === '401866475' || e.id === '401858541' ? liveFromFixture(e, 4, 180) : e));
    }
    async function page(locals: Record<string, unknown>) {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        return container.renderToString(SchedulePage, {
            props: { season: 2026, week: 13, isScoreboard: true, games: liveGames() },
            request: new Request('https://gameonpaper.com/'),
            locals: locals as any,
        });
    }

    test('the helper turns a Final live: the fixture is no cue, the edited copy is a cue', async () => {
        const { calculateSpiceLevel } = await import('../src/utils/misc');
        const levels = (games: any[]) => Object.fromEntries(games.map((e) => [e.id, calculateSpiceLevel(e)]));
        expect(levels(w13Events())).toEqual({ '401866475': 'none', '401858541': 'none', '401871082': 'none' });
        expect(levels(liveGames())).toEqual({ '401866475': 'close-late', '401858541': 'ranked-close-late', '401871082': 'none' });
        // the fixture itself is untouched (structuredClone)
        expect(w13Events().every((e) => e.status.type.completed === true)).toBe(true);
    });

    test('flag on: each live card has a pill in its border colour; the Final has none', async () => {
        const html = await page({}) /* the public viewer */;
        const grid = html.slice(html.indexOf('class="row mb-3'));
        const card = (id: string) => {
            const at = grid.indexOf(`/game/${id}`);
            return grid.slice(grid.lastIndexOf('<div class="col-xl-3', at), at);
        };
        expect(card('401866475')).toMatch(/class="row border rounded m-2 mb-4 spice-level-close-late flex-grow-1" role="group" aria-label="Close late"/);
        expect(card('401866475')).toContain('<span class="badge rounded-pill spice-cue spice-level-close-late align-self-start ms-auto">Close late</span>');
        expect(card('401866475')).toContain('3:00 - 4th');
        expect(card('401858541')).toMatch(/spice-level-ranked-close-late flex-grow-1" role="group" aria-label="Ranked, close late"/);
        expect(card('401858541')).toContain('<span class="badge rounded-pill spice-cue spice-level-ranked-close-late align-self-start ms-auto">Ranked, close late</span>');
        expect(card('401871082')).not.toContain('spice-cue');
        expect([...grid.matchAll(/class="badge rounded-pill spice-cue /g)]).toHaveLength(2);
    });

    test('flag on: the phone rows carry the same pills (no border there, so the fill is the cue)', async () => {
        const html = await page({}) /* the public viewer */;
        const rows = html.slice(html.indexOf('game-compact-list'), html.indexOf('class="row mb-3'));
        const row = (id: string) => {
            const at = rows.indexOf(`/game/${id}`);
            expect(at).toBeGreaterThan(-1);
            return rows.slice(at, rows.indexOf('</a>', at));
        };
        expect(row('401866475')).toContain('<span class="badge rounded-pill spice-cue spice-level-close-late align-self-center flex-shrink-0">Close late</span>');
        expect(row('401858541')).toContain('<span class="badge rounded-pill spice-cue spice-level-ranked-close-late align-self-center flex-shrink-0">Ranked, close late</span>');
        expect(row('401871082')).not.toContain('spice-cue');
    });

    test('flag off: the live cards keep their borders and show no pill', async () => {
        const html = await page({ flagOverrides: { 'spice-cues': false } });
        expect(html).toContain('spice-level-close-late');
        expect(html).toContain('spice-level-ranked-close-late');
        expect(html).not.toContain('spice-cue');
    });
});

// The pill's fill is its border level's colour, and its text passes WCAG AA (4.5:1) on every fill, in both
// themes: dark-index.css (a prefers-color-scheme overlay loaded after index.css) must not refill or recolour it.
describe('spice cue pill colours', () => {
    const css = readFileSync(new URL('../public/assets/css/index.css', import.meta.url), 'utf8');
    const dark = readFileSync(new URL('../public/assets/css/dark-index.css', import.meta.url), 'utf8');
    const decl = (sel: string, prop: string) => {
        const body = css.match(new RegExp(`(?:^|\\n)${sel.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
        const hex = body.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})\\b`))?.[1];
        return hex && `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
    };
    const luminance = (hex: string) => {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
            .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    };
    const levels = ['close-late', 'ranked-upset', 'ranked-close-late', 'fcs-upset'];

    test('each pill is filled with its own border colour', () => {
        for (const level of levels) {
            const border = decl(`.spice-level-${level}`, 'border-color');
            expect(border, level).toBeTruthy();
            expect(decl(`.spice-cue.spice-level-${level}`, 'background-color')?.toUpperCase(), level).toBe(border!.toUpperCase());
        }
    });

    test('the pill text passes AA on every fill', () => {
        const text = decl('.badge.spice-cue', 'color');
        expect(text).toBeTruthy();
        for (const level of levels) {
            expect(contrast(text!, decl(`.spice-cue.spice-level-${level}`, 'background-color')!), level).toBeGreaterThanOrEqual(4.5);
        }
    });

    test('dark theme: nothing in dark-index.css overrides the pill, and its .badge colour is outranked', () => {
        expect(dark).not.toContain('spice-cue');
        // dark-index.css recolours .badge text (one class); .badge.spice-cue (two classes) wins
        expect(dark).toMatch(/\.badge\s*\{[^}]*color:/);
        // dark-index.css only re-sets the border colours, never a background, so the fill stays
        expect(dark).not.toMatch(/\.spice-level-[\w-]+\s*\{[^}]*background/);
    });
});
