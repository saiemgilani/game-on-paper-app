/**
 * 'cfb-follow-conferences' (ACC-2026-0509) on real renders: the scoreboard (fixtures/README.md: cfb/scoreboard-2026-w13.json) and the
 * rivalries list. The browser half only reorders: nothing is hidden, and unfollowing puts the server's order back.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { followConferences, followRivalries, rivalryKey } from '../src/utils/followGroups';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { FOLLOW_KEY, initFollows, readFollows } from '../src/utils/followGroups.client';
import { applyMyTeams } from '../src/utils/myTeams';
import rivalryData from '../src/static/cfb-rivalries.json';
import { rivalries, type RivalryEntry } from '../src/utils/rivalries';

const events = JSON.parse(readFileSync(new URL('./fixtures/cfb/scoreboard-2026-w13.json', import.meta.url), 'utf8')).content.sbData.events;
const only = { 'gop-plus': false, 'scoreboard-pins': false };
let container: AstroContainer;
let page: string, off: string;
const scoreboard = async (flag: boolean, props = {}) => {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: 13, isScoreboard: true, games: events, ...props },
        request: new Request('https://gameonpaper.com/'), locals: { preview: true, flagOverrides: { ...only, 'cfb-follow-conferences': flag } } as any,
    });
    return html.replace(/ uid="[^"]*"/g, '');
};
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    [page, off] = [await scoreboard(true), await scoreboard(false)];
}, 60_000);

const memory = (value?: string) => {
    const kept = new Map(value === undefined ? [] : [[FOLLOW_KEY, value]]);
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, kept };
};
const open = (html: string, store = memory()) => {
    const doc = new JSDOM(html).window.document;
    initFollows(doc, () => store);
    return { doc, store };
};
const tick = (doc: Document, value: string, on: boolean) => {
    const box = doc.querySelector<HTMLInputElement>(`[data-follow="${value}"]`)!;
    box.checked = on;
    box.dispatchEvent(new doc.defaultView!.Event('change'));
};
/** what a list shows, in order: its lines' text and its games' team ids */
const order = (list: Element) => [...list.children].filter((el) => el.tagName !== 'SCRIPT').map((el) => {
    const ids = [...el.querySelectorAll('img[class*="team-logo-"]')].map((i) => /team-logo-(\d+)/.exec(i.className)![1]);
    return ids.length ? ids.join('@') : el.textContent!.replace(/\s+/g, ' ').trim();
});
const phone = (doc: Document) => doc.querySelector('.game-compact-list')!;
const cards = (doc: Document) => doc.querySelector('.col-xl-3')!.parentElement!;

describe('what the server offers', () => {
    test("every FBS conference of the season, with the page's teams in it", () => {
        const list = followConferences(events, 2026);
        expect(list.map((c) => c.name)).toEqual(expect.arrayContaining(['ACC', 'American', 'Big 12', 'Big Ten', 'C-USA', 'MAC', 'Mountain West', 'Pac-12', 'SEC', 'Sun Belt']));
        expect(list.map((c) => c.name).join()).not.toMatch(/Top 25|FBS \(|FCS|Big Sky/);
        expect(list.find((c) => c.name === 'Big Ten')!.teams.toSorted()).toEqual(['2483', '264']);
        expect(list.find((c) => c.name === 'SEC')!.teams).toEqual([]);
    });
    test('the rivalries are the pairs that play, either way around; one name twice says the teams', () => {
        const game = (a: number, b: number, x = 'A', y = 'B') => ({ competitions: [{ competitors: [{ id: a, team: { abbreviation: x } }, { id: String(b), team: { abbreviation: y } }] }] });
        const iron = rivalryData.rivalries.find((r) => r.name === 'Iron Bowl')!;
        expect(followRivalries([game(iron.a, iron.b), game(iron.b, 1)])).toEqual([{ key: rivalryKey(iron.b, iron.a), name: 'Iron Bowl' }]);
        const bells = rivalryData.rivalries.filter((r) => r.name === 'Battle for the Bell');
        expect(bells.length).toBeGreaterThan(1);
        expect(followRivalries(bells.map((r, i) => game(r.a, r.b, `H${i}`, `V${i}`))).map((r) => r.name)).toEqual(bells.map((_, i) => `Battle for the Bell (V${i} vs. H${i})`));
    });
});

describe('the scoreboard', () => {
    test('the page without the panel and its script is the flag-off page, byte for byte', () => {
        const bare = page.replace(/<details id="follow-groups"[\s\S]*?<\/details>\s*/, '').replace(/<script type="module" src="[^"]*FollowGroups[^"]*"><\/script>/, '');
        expect(page).not.toBe(off);
        expect(bare).toBe(off);
    });
    test('no panel for the NFL or a page with no games', async () => {
        expect(await scoreboard(true, { games: [] })).not.toContain('follow-groups');
    }, 60_000);

    test("a followed conference's game goes to the top of both lists and back", () => {
        const { doc, store } = open(page);
        const [phoneWas, cardsWas] = [order(phone(doc)), order(cards(doc))];
        const last = cardsWas.at(-1)!;  // the page's last game, so a move shows
        const conference = followConferences(events, 2026).find((c) => c.teams.some((t) => last.split('@').includes(t)))!;
        tick(doc, `c:${conference.id}`, true);
        expect(order(cards(doc))).toEqual(['Following', last, 'Other games', ...cardsWas.filter((g) => g !== last)]);
        const now = order(phone(doc));
        expect(now[0]).toMatch(/^Following: ./);
        expect(now[1]).toBe(last);
        // the line it left goes with it when no other game is under it, and every game is still there once
        expect(now.filter((x) => x.includes('@')).toSorted()).toEqual(phoneWas.filter((x) => x.includes('@')).toSorted());
        now.forEach((x, i) => { if (!x.includes('@')) expect(now[i + 1]).toContain('@'); });
        expect(JSON.parse(store.kept.get(FOLLOW_KEY)!)).toEqual({ c: [conference.id], r: [] });
        expect(doc.querySelector('[data-follow-count]')!.textContent).toBe('(1)');
        tick(doc, `c:${conference.id}`, false);
        expect(order(phone(doc))).toEqual(phoneWas);
        expect(order(cards(doc))).toEqual(cardsWas);
    });
    test("the phone list's Finished line stays over the finished games left below the followed ones", () => {
        const doc = new JSDOM(page).window.document, slots = [...phone(doc).querySelectorAll('.gb-slot')], line = doc.createElement('h5');
        line.id = 'finished-games';
        line.textContent = 'Finished';
        slots.at(-1)!.parentElement!.insertBefore(line, slots.at(-1)!);
        initFollows(doc, () => memory());
        const was = order(phone(doc)), at = was.indexOf('Finished'), conferences = followConferences(events, 2026);
        const of = (game: string) => conferences.find((c) => c.teams.some((t) => game.split('@').includes(t)))!;
        const first = was.find((x) => x.includes('@'))!, over = was.slice(at + 2);
        expect(at).toBeGreaterThan(0);
        tick(doc, `c:${of(first).id}`, true);
        const now = order(phone(doc));
        expect(now[1]).toBe(first);
        const left = now.slice(now.indexOf('Finished') + 2);
        expect(left).toEqual(over.filter((g) => !now.slice(0, now.indexOf('Finished')).includes(g)));
        expect(now.filter((x) => x === 'Finished')).toHaveLength(left.length ? 1 : 0);
        tick(doc, `c:${of(first).id}`, false);
        expect(order(phone(doc))).toEqual(was);
        applyMyTeams(doc, new Set(first.split('@')), true);
        expect(line.hidden).toBe(true);
        applyMyTeams(doc, new Set(over[0].split('@')), true);
        expect(line.hidden).toBe(false);
    });
    test('the kept list is applied on load, and a conference not on this page stays followed', () => {
        const store = memory('{"c":["8","5"],"r":["52-2633"]}');
        const { doc } = open(page, store);
        expect(order(cards(doc)).slice(0, 2)).toEqual(['Following', expect.stringContaining('264')]);
        tick(doc, 'c:5', false);
        expect(JSON.parse(store.kept.get(FOLLOW_KEY)!)).toEqual({ c: ['8'], r: ['52-2633'] });
    });
    test('beside the My teams filter, no line stands over hidden games', () => {
        const { doc } = open(page, memory('{"c":["5"]}'));
        applyMyTeams(doc, new Set(['2229']), true);
        const shown = (list: Element) => [...list.children].filter((el) => el.tagName !== 'SCRIPT' && !(el as HTMLElement).hidden).length;
        expect(shown(phone(doc))).toBe(2);
        expect(shown(cards(doc))).toBe(2);
        tick(doc, 'c:5', false);
        expect(shown(phone(doc))).toBe(2);
        expect(shown(cards(doc))).toBe(1);
    });
    test('what is kept is checked, and storage that throws changes nothing', () => {
        expect(readFollows(memory('not json')).c.size).toBe(0);
        const odd = readFollows(memory('{"c":["8","<b>",null],"r":"x"}'));
        expect([[...odd.c], [...odd.r]]).toEqual([['8'], []]);
        const doc = new JSDOM(page).window.document;
        expect(() => initFollows(doc, () => { throw new Error('denied'); })).not.toThrow();
        tick(doc, 'c:5', true);
        expect(order(cards(doc))[0]).toBe('Following');
        expect(doc.getElementById('follow-groups')!.style.visibility).toBe('');
    });
});

test('/rivalries: a box a row, followed ones first on the next visit; none with the flag off', async () => {
    const { default: Rivalries } = await import('../src/components/teamtools/Rivalries.astro');
    const list = rivalries(rivalryData.rivalries as unknown as RivalryEntry[], [], 0);
    const render = (flag: boolean) => container.renderToString(Rivalries, {
        props: { sort: 'name', list, stale: false, through: 2025 }, request: new Request('https://gameonpaper.com/rivalries'),
        locals: { league: 'cfb', preview: true, flagOverrides: { 'cfb-follow-conferences': flag } } as any,
    });
    expect(await render(false)).not.toContain('data-follow');
    const html = await render(true);
    const rows = (doc: Document) => [...doc.querySelectorAll<HTMLElement>('tbody tr')].map((r) => r.dataset.followRivalry);
    const first = open(html), was = rows(first.doc), pick = was[40]!;
    const selector = FLAG_EVIDENCE['cfb-follow-conferences'].selectors!['/rivalries']!;
    expect(new JSDOM(html).window.document.querySelector(selector)).toBeNull();
    expect(first.doc.querySelectorAll(selector)).toHaveLength(135);
    expect(new Set(was).size).toBe(135);
    expect(new Set([...first.doc.querySelectorAll('[data-follow]')].map((b) => b.getAttribute('aria-label'))).size).toBe(135);
    tick(first.doc, `r:${pick}`, true);
    expect(rows(first.doc)).toEqual(was);  // the row stays under the reader's finger
    expect(rows(open(html, first.store).doc)).toEqual([pick, ...was.filter((k) => k !== pick)]);
}, 60_000);
