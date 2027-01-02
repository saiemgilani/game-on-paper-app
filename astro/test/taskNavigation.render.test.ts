import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { beforeAll, expect, test } from 'vitest';
import { renderLocals } from './helpers/renderLocals';
import Footer from '../src/components/Footer.astro';
import Header from '../src/components/Header.astro';
import { toolSearch } from '../src/components/search/toolSearch';
import { METRIC_YEAR } from '../src/utils/constants';
import { LEAGUES, type League } from '../src/utils/league';

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function render(league: League, flags: Record<string, boolean> = {}, preview = true, path = '/glossary') {
    const url = 'https://gameonpaper.com' + LEAGUES[league].urlPrefix + path;
    const html = await container.renderToString(Header, {
        request: new Request(url), locals: renderLocals({ league, preview, flagOverrides: flags }),
    });
    const { window } = new JSDOM(html, { url, runScripts: 'outside-only' });
    const doc = window.document;
    const script = doc.querySelector('#task-navigation ~ script[src="/assets/js/task-navigation.js"]');
    const original = [...doc.querySelectorAll<HTMLAnchorElement>('#navOptions > ul a:not([href="#"])')];
    // jsdom does not implement native dialogs. The browser walkthrough exercises real focus and dismissal.
    const dialog = doc.querySelector('dialog');
    if (dialog && !dialog.showModal) dialog.showModal = () => { dialog.open = true; };
    if (dialog && !dialog.close) dialog.close = () => { dialog.open = false; };
    const enhance = () => script && window.eval(readFileSync(new URL('../public/assets/js/task-navigation.js', import.meta.url), 'utf8'));
    return { doc, original, enhance };
}

test('an incomplete dialog API keeps header links in place', async () => {
    const { doc, enhance, original } = await render('nfl');
    Object.defineProperty(doc.querySelector('dialog')!, 'close', { value: undefined });
    enhance();
    expect(doc.querySelector('.task-ready')).toBeNull();
    expect(original.every(link => link.closest('#navOptions > ul'))).toBe(true);
});

test('modified or cancelled link activations keep the directory open', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const directory = doc.querySelector<HTMLDialogElement>('#task-directory')!;
    const link = directory.querySelector<HTMLAnchorElement>('[data-task="Players"] a')!;
    // Observe the state after the directory listener and avoid actual navigation.
    doc.addEventListener('click', event => event.preventDefault());
    for (const modifier of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
        link.dispatchEvent(new doc.defaultView!.MouseEvent('click', { bubbles: true, cancelable: true, [modifier]: true }));
        expect(directory.open).toBe(true);
    }
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    link.click();
    expect(directory.open).toBe(true);
    link.click();
    expect(directory.open).toBe(false);
});

test('viewport pans reveal the filter and phone shortcuts below a wrapped heading', async () => {
    const { doc, enhance } = await render('nfl');
    const win = doc.defaultView!;
    const viewport = Object.assign(new win.EventTarget(), { offsetTop: 50, height: 320 });
    Object.defineProperty(win, 'visualViewport', { value: viewport });
    enhance();
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const directory = doc.querySelector<HTMLDialogElement>('#task-directory')!;
    const bar = doc.querySelector('#task-title')!.parentElement!;
    Object.defineProperty(directory, 'getBoundingClientRect', { value: () => ({ bottom: 666 }) });
    Object.defineProperty(bar, 'getBoundingClientRect', { value: () => ({ bottom: 190 }) });
    for (const selector of ['[data-directory-filter] input', '[data-jump]', '[data-task="Players"] a']) {
        const control = directory.querySelector<HTMLElement>(selector)!;
        control.focus();
        directory.scrollTop = 500;
        Object.defineProperty(control, 'getBoundingClientRect', { value: () => ({ top: 155, bottom: 199 }) });
        viewport.dispatchEvent(new win.Event('scroll'));
        expect(directory.scrollTop).toBe(457);
        expect(doc.activeElement).toBe(control);
    }
});

test('the fixed preview badge clears the phone task strip only when navigation is enabled', async () => {
    const css = readFileSync(new URL('../public/assets/css/task-navigation.css', import.meta.url), 'utf8');
    for (const enabled of [true, false]) {
        const html = await container.renderToString(Footer, {
            request: new Request('https://gameonpaper.com/nfl'),
            locals: renderLocals({ league: 'nfl', preview: true, flagOverrides: { 'task-navigation': enabled } }),
        });
        const badge = new JSDOM(html).window.document.querySelector('.badge')!;
        expect(badge.textContent).toBe('PREVIEW');
        expect(badge.id).toBe(enabled ? 'task-preview-badge' : '');
    }
    expect(css).toMatch(/#task-preview-badge[^{}]*\{[^}]*translate:[^}]*var\(--task-space\)/);
    expect(css).toMatch(/#task-preview-badge:not\(\[data-admin-preview\]\)\s*\{[^}]*pointer-events:\s*none/);
});

test('the script runs before the page below the Header is drawn', async () => {
    const { doc } = await render('mbb');
    const script = doc.querySelector('#task-navigation ~ script[src="/assets/js/task-navigation.js"]')!;
    // later than that, swapping the Header moves the page: a layout shift of 0.2 on every preview page
    for (const late of ['defer', 'async', 'type', 'nomodule']) expect(script.hasAttribute(late), late).toBe(false);
    // it reads the menu it replaces, so the menu comes first
    expect(doc.querySelector('#navOptions > ul')!.compareDocumentPosition(script) & 4).toBe(4);
});

test('the preview badge uses reserved phone navigation space and returns to its desktop position', async () => {
    const { doc, enhance } = await render('nfl');
    const win = doc.defaultView!;
    const media = Object.assign(new win.EventTarget(), { matches: true });
    Object.defineProperty(win, 'matchMedia', { value: () => media });
    const footer = doc.createElement('footer');
    footer.innerHTML = await container.renderToString(Footer, {
        request: new Request('https://gameonpaper.com/nfl'),
        locals: renderLocals({ league: 'nfl', preview: true, flagOverrides: { 'task-navigation': true } }),
    });
    doc.body.appendChild(footer);
    const badge = footer.querySelector('#task-preview-badge')!;
    enhance();
    doc.dispatchEvent(new win.Event('DOMContentLoaded'));
    expect(doc.querySelector('#task-strip')!.contains(badge)).toBe(true);
    media.matches = false;
    media.dispatchEvent(new win.Event('change'));
    expect(footer.contains(badge)).toBe(true);
    media.matches = true;
    media.dispatchEvent(new win.Event('change'));
    expect(doc.querySelector('#task-strip')!.contains(badge)).toBe(true);
    expect(doc.querySelectorAll('#task-preview-badge')).toHaveLength(1);
});

test('cached markup without filter controls keeps every fallback link', async () => {
    const { doc, original, enhance } = await render('nfl');
    doc.querySelector('[data-directory-filter]')!.remove();
    enhance();
    expect(original.length).toBeGreaterThan(0);
    expect(original.every(link => link.closest('#navOptions > ul'))).toBe(true);
    expect(doc.querySelector('.task-ready')).toBeNull();
});

test.each(Object.keys(LEAGUES) as League[])('%s can narrow and restore the directory without changing links', async league => {
    const { doc, enhance } = await render(league);
    enhance();
    const open = doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!;
    open.click();
    const search = doc.querySelector<HTMLInputElement>('[data-directory-filter] input')!;
    const status = doc.querySelector('[data-directory-filter] [role=status]')!;
    const links = () => Array.from(doc.querySelectorAll('#task-sections a:not([hidden])'), a => a.getAttribute('href'));
    const original = links();
    const jumps = doc.querySelector<HTMLElement>('[data-directory-jumps]')!;
    expect(jumps.hidden).toBe(false);
    const buttons = [...jumps.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
    expect(buttons.map(b => b.textContent)).toEqual(['Games', 'Leaders', 'Teams', 'Players', 'Explore']);
    for (const jump of buttons) {
        jump.click();
        expect(doc.activeElement).toBe(doc.querySelector(`[data-task="${jump.dataset.jump}"] a`));
        const back = doc.querySelector<HTMLButtonElement>('#task-title + button')!;
        expect(back.hidden).toBe(false);
        back.click();
        expect(doc.activeElement).toBe(jump);
        expect(back.hidden).toBe(true);
    }
    const filter = (value: string) => {
        search.value = value;
        search.dispatchEvent(new doc.defaultView!.Event('input'));
    };
    filter('zzz-no-such-page');
    expect(links()).toEqual([]);
    expect(jumps.hidden).toBe(true);
    expect(status.textContent).toContain('No matches');
    filter('LEADERS');
    expect(links().length).toBeGreaterThan(0);
    expect(links().length).toBeLessThan(original.length);
    filter('');
    expect(links()).toEqual(original);
    expect(jumps.hidden).toBe(false);
    filter('zzz');
    open.click();
    expect(search.value).toBe('');
    expect(links()).toEqual(original);
});

test.each(['[data-task="Players"]', '#task-strip', '#task-strip [data-open="Directory"]', '[data-task="Saved"]'])(
    'a cached directory without %s preserves the original links', async selector => {
    const { doc, original, enhance } = await render('nfl');
    doc.querySelector(selector)!.remove();
    enhance();
    expect(doc.querySelector('#task-navigation')?.hasAttribute('hidden')).toBe(true);
    expect(original.every(link => link.closest('#navOptions > ul'))).toBe(true);
});

test('phone shortcut keys stay among available tasks without activating them', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const jumps = [...doc.querySelectorAll<HTMLButtonElement>('[data-jump]')];
    for (const jump of jumps.filter(b => !b.hidden)) {
        const section = doc.getElementById(jump.getAttribute('aria-controls')!);
        expect(section?.dataset.task).toBe(jump.dataset.jump);
        const heading = doc.getElementById(section!.getAttribute('aria-labelledby')!);
        expect(heading).toBe(section!.querySelector('h3'));
        expect(heading!.textContent).toBe(jump.textContent);
    }
    jumps[1].hidden = true;
    jumps[0].focus();
    const key = (key: string, ctrlKey = false) => doc.activeElement!.dispatchEvent(
        new doc.defaultView!.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey }));
    expect(key('ArrowRight', true)).toBe(true);
    expect(key('ArrowRight')).toBe(false);
    expect(doc.activeElement).toBe(jumps[2]);
    key('ArrowLeft');
    expect(doc.activeElement).toBe(jumps[0]);
    key('End');
    expect(doc.activeElement).toBe(jumps.at(-1));
    key('Home');
    expect(doc.activeElement).toBe(jumps[0]);
    expect(doc.querySelector<HTMLButtonElement>('#task-title + button')!.hidden).toBe(true);
});

test('resizing the open directory keeps the same focused link visible below the sticky bar', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    const win = doc.defaultView!;
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const directory = doc.querySelector<HTMLDialogElement>('#task-directory')!;
    const link = directory.querySelector<HTMLAnchorElement>('[data-task="Players"] a')!;
    const bar = directory.querySelector('#task-title')!.parentElement!;
    let top = 850;
    Object.defineProperty(directory, 'getBoundingClientRect', { value: () => ({ top: 0, bottom: 560 }) });
    Object.defineProperty(bar, 'getBoundingClientRect', { value: () => ({ bottom: 50 }) });
    Object.defineProperty(link, 'getBoundingClientRect', { value: () => ({ top, bottom: top + 44 }) });
    link.focus();
    win.dispatchEvent(new win.Event('resize'));
    expect(doc.activeElement).toBe(link);
    expect(directory.scrollTop).toBeGreaterThanOrEqual(334);
    const scroll = directory.scrollTop;
    top = 10;
    win.dispatchEvent(new win.Event('resize'));
    expect(directory.scrollTop).toBeLessThanOrEqual(scroll - 40);
    expect(doc.activeElement).toBe(link);
});

test('closing after narrowing returns focus to More when the desktop opener disappeared', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    const win = doc.defaultView!;
    const opener = doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Players"]')!;
    const more = doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!;
    const dialog = doc.querySelector<HTMLDialogElement>('#task-directory')!;
    let wide = true;
    Object.defineProperty(opener, 'getClientRects', { value: () => wide ? [{}] : [] });
    opener.focus();
    opener.click();
    wide = false;
    win.dispatchEvent(new win.Event('resize'));
    expect(dialog.open).toBe(true);
    dialog.open = false;
    dialog.dispatchEvent(new win.Event('close'));
    expect(doc.activeElement).toBe(more);
    expect(more.getAttribute('aria-controls')).toBe(dialog.id);
    expect(more.getAttribute('aria-haspopup')).toBe('dialog');
});

test('resizing the closed directory recovers focus from a hidden strip button only', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    const win = doc.defaultView!;
    const strip = doc.querySelector('#task-strip')!;
    const players = strip.querySelector<HTMLButtonElement>('[data-open="Players"]')!;
    const more = strip.querySelector<HTMLButtonElement>('[data-open="Directory"]')!;
    const resize = () => win.dispatchEvent(new win.Event('resize'));
    let visible = true;
    Object.defineProperty(players, 'getClientRects', { value: () => visible ? [{}] : [] });
    players.focus();
    resize();
    expect(doc.activeElement).toBe(players);
    visible = false;
    players.blur();
    resize();
    expect(doc.activeElement).toBe(more);
    players.focus();
    const scores = strip.querySelector('a')!;
    scores.focus();
    resize();
    expect(doc.activeElement).toBe(scores);
});

test('phone shortcuts support keyboard return and widening the directory recovers focus', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const win = doc.defaultView!;
    const input = doc.querySelector<HTMLInputElement>('[data-directory-filter] input')!;
    const jump = doc.querySelector<HTMLButtonElement>('[data-jump="Players"]')!;
    const back = doc.querySelector<HTMLButtonElement>('#task-title + button')!;
    // jsdom has no layout. Only the mobile back button has a box in this test.
    Object.defineProperty(back, 'getClientRects', { value: () => back.hidden ? [] : [{}] });
    input.value = 'NFL';
    input.dispatchEvent(new win.Event('input'));
    for (const key of ['ArrowUp', 'Escape']) {
        jump.click();
        expect(doc.activeElement).toBe(doc.querySelector('[data-task="Players"] a'));
        win.dispatchEvent(new win.Event('resize'));
        expect(doc.activeElement).toBe(doc.querySelector('[data-task="Players"] a'));
        doc.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true }));
        expect(doc.activeElement).toBe(jump);
        expect(back.hidden).toBe(true);
    }
    jump.blur();
    win.dispatchEvent(new win.Event('resize'));
    expect(doc.activeElement).toBe(input);
    expect(input.value).toBe('NFL');
});

test('a keyboard shrinking only the visual viewport reveals the focused result', async () => {
    const { doc, enhance } = await render('nfl');
    const win = doc.defaultView!;
    const viewport = Object.assign(new win.EventTarget(), { offsetTop: 50, height: 320 });
    Object.defineProperty(win, 'visualViewport', { value: viewport });
    enhance();
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const directory = doc.querySelector<HTMLDialogElement>('#task-directory')!;
    const link = doc.querySelector<HTMLAnchorElement>('[data-task="Players"] a')!;
    link.focus();
    Object.defineProperty(directory, 'getBoundingClientRect', { value: () => ({ bottom: 666 }) });
    Object.defineProperty(link, 'getBoundingClientRect', { value: () => ({ top: 380, bottom: 424 }) });
    viewport.dispatchEvent(new win.Event('resize'));
    expect(directory.scrollTop).toBe(62);
    expect(doc.activeElement).toBe(link);
});

test('Home and End traverse matching links without taking over the search field', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    const win = doc.defaultView!;
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const input = doc.querySelector<HTMLInputElement>('[data-directory-filter] input')!;
    input.value = 'players';
    input.dispatchEvent(new win.Event('input'));
    const press = (key: string) => doc.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    input.focus();
    expect(press('End')).toBe(true);
    press('ArrowDown');
    const links = doc.querySelectorAll('[data-task]:not([hidden]) a:not([hidden])');
    expect(links.length).toBeGreaterThan(1);
    press('End');
    expect(doc.activeElement).toBe(links[links.length - 1]);
    press('Home');
    expect(doc.activeElement).toBe(links[0]);
});

test('reverse navigation reveals the focused link under a wrapped phone heading', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    const win = doc.defaultView!;
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const directory = doc.querySelector<HTMLDialogElement>('#task-directory')!;
    const bar = directory.querySelector('#task-title')!.parentElement!;
    const [first, next] = directory.querySelectorAll<HTMLAnchorElement>('[data-task="Players"] a');
    next.focus();
    directory.scrollTop = 500;
    Object.defineProperty(directory, 'getBoundingClientRect', { value: () => ({ bottom: 666 }) });
    Object.defineProperty(bar, 'getBoundingClientRect', { value: () => ({ bottom: 190 }) });
    Object.defineProperty(first, 'getBoundingClientRect', { value: () => ({ top: 155, bottom: 199 }) });
    next.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(doc.activeElement).toBe(first);
    expect(directory.scrollTop).toBeLessThanOrEqual(465);
});

test('directory keyboard reset, no-match and first-match behavior', async () => {
    const { doc, enhance } = await render('nfl');
    enhance();
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const input = doc.querySelector<HTMLInputElement>('[data-directory-filter] input')!;
    const win = doc.defaultView!;
    const press = (key: string, isComposing = false) => input.dispatchEvent(
        new win.KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true }));
    input.focus();
    input.value = 'NFL';
    input.dispatchEvent(new win.Event('input'));
    expect(press('Enter')).toBe(true);
    expect(doc.activeElement).toBe(input);
    input.value = 'no-such-destination';
    input.dispatchEvent(new win.Event('input'));
    expect(press('ArrowDown')).toBe(true);
    expect(doc.activeElement).toBe(input);
    expect(press('Escape', true)).toBe(true);
    expect(input.value).not.toBe('');
    expect(press('Escape')).toBe(false);
    expect(input.value).toBe('');
    expect(press('Escape')).toBe(true);
    input.value = 'Leaders NFL Team';
    input.dispatchEvent(new win.Event('input'));
    expect(press('Enter', true)).toBe(true);
    expect(press('Enter')).toBe(false);
    expect(doc.activeElement?.textContent).toContain('Team Leaders');
    expect(doc.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true,
    }))).toBe(false);
    expect(input.value).toBe('');
    expect(doc.activeElement).toBe(input);
    input.value = 'Team Leaders';
    input.dispatchEvent(new win.Event('input'));
    expect(press('ArrowDown')).toBe(false);
    expect(doc.activeElement?.textContent).toContain('Team Leaders');
    const up = (altKey: boolean) => doc.activeElement!.dispatchEvent(
        new win.KeyboardEvent('keydown', { key: 'ArrowUp', altKey, bubbles: true, cancelable: true }));
    const dialog = doc.querySelector<HTMLDialogElement>('#task-directory')!;
    const status = doc.querySelector('[data-directory-filter] [role="status"]')!;
    const announcement = status.textContent;
    expect(announcement).toMatch(/destination/);
    dialog.scrollTop = 220;
    expect(up(true)).toBe(true);
    expect(doc.activeElement).not.toBe(input);
    expect(up(false)).toBe(false);
    expect(doc.activeElement).toBe(input);
    expect(input.value).toBe('Team Leaders');
    expect(dialog.scrollTop).toBe(0);
    expect(status.textContent).toBe(announcement);
    input.value = 'team';
    input.dispatchEvent(new win.Event('input'));
    const matches = doc.querySelectorAll('[data-task]:not([hidden]) a:not([hidden])');
    expect(matches.length).toBeGreaterThan(1);
    press('ArrowDown');
    expect(doc.activeElement).toBe(matches[0]);
    doc.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(doc.activeElement).toBe(matches[1]);
    up(false);
    expect(doc.activeElement).toBe(matches[0]);
});

test('a delayed close event cannot steal focus from a reopened directory', async () => {
    const { doc, enhance } = await render('cfb');
    enhance();
    const win = doc.defaultView!;
    const dialog = doc.querySelector<HTMLDialogElement>('#task-directory')!;
    const more = doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!;
    const leaders = doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Leaders"]')!;
    Object.defineProperty(leaders, 'getClientRects', { value: () => [{}] });
    more.click();
    dialog.open = false;
    leaders.click();
    const link = dialog.querySelector<HTMLAnchorElement>('[data-task="Leaders"] a')!;
    link.focus();
    dialog.dispatchEvent(new win.Event('close'));
    expect(doc.activeElement).toBe(link);
    dialog.open = false;
    dialog.dispatchEvent(new win.Event('close'));
    expect(doc.activeElement).toBe(leaders);
});

test('public, disabled and unsupported clients keep the existing Header', async () => {
    expect((await render('cfb', {}, false)).doc.querySelector('#task-navigation')).toBeNull();
    expect((await render('nba', { 'task-navigation': false })).doc.querySelector('#task-navigation')).toBeNull();
    const { doc, enhance } = await render('nfl');
    const dialog = doc.querySelector('dialog')!;
    Object.defineProperty(dialog, 'showModal', { value: undefined });
    enhance();
    expect(doc.querySelector('.task-ready')).toBeNull();
    expect(doc.querySelector('#navOptions > ul a')).toBeTruthy();
});

test.each(Object.keys(LEAGUES) as League[])('%s keeps its links, scores, league and paid labels', async league => {
    const { doc, original, enhance } = await render(league);
    const { urlPrefix, sport } = LEAGUES[league];
    const scores = sport === 'football' ? urlPrefix || '/' : urlPrefix + '/scoreboard';
    enhance();
    const directory = doc.querySelector('#task-directory')!;
    expect(doc.querySelector('.task-ready')).toBeTruthy();
    expect(doc.querySelector('link[href="/assets/css/task-navigation.css"]')).toBeTruthy();
    for (const button of doc.querySelectorAll('#task-strip [data-open]')) {
        expect(button.getAttribute('aria-haspopup')).toBe('dialog');
        expect(button.getAttribute('aria-controls')).toBe(directory.id);
    }
    expect(doc.querySelector('#task-strip a')?.getAttribute('href')).toBe(scores);
    expect(doc.querySelector('[data-task="Saved"] a')?.getAttribute('href')).toBe(scores + '#my-teams');
    expect(doc.querySelector('[data-task="Professional"] a')?.getAttribute('href')).toBe('/pro');
    expect(doc.querySelector('.league-switch')?.textContent?.trim()).toBe(LEAGUES[league].shortName);
    for (const task of ['Games', 'Leaders', 'Teams', 'Players', 'Explore']) {
        expect(directory.querySelector(`[data-task="${task}"] a`)).toBeTruthy();
    }
    for (const link of original) expect(directory.contains(link), link.href).toBe(true);
    if (sport === 'football') {
        expect(directory.querySelector('[data-task="Leaders"] a')?.getAttribute('href')).toBe(urlPrefix + '/leaders/teams?season=' + METRIC_YEAR);
    }
});

test('Home and End skip phone tasks with no granted destinations', async () => {
    const { doc, original, enhance } = await render('nfl');
    for (const link of original) if (!/^\/nfl\/(?:teams$|year\/\d+\/players\/)/.test(link.pathname)) link.remove();
    enhance();
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const jumps = [...doc.querySelectorAll<HTMLButtonElement>('[data-jump]:not([hidden])')];
    expect(jumps.map(button => button.dataset.jump)).toEqual(['Leaders', 'Teams', 'Players']);
    jumps[1].focus();
    for (const [key, destination] of [['Home', jumps[0]], ['End', jumps[2]]] as const) {
        doc.activeElement!.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key, bubbles: true }));
        expect(doc.activeElement).toBe(destination);
    }
});

test('the current scoreboard never links to a potentially absent My teams bar', async () => {
    for (const league of ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const) {
        const { doc, enhance } = await render(league, {}, true, LEAGUES[league].sport === 'football' ? '/' : '/scoreboard');
        enhance();
        expect(doc.querySelector('#task-directory')).toBeTruthy();
        expect(doc.querySelector('[data-task="Saved"] a[href$="#my-teams"]')).toBeNull();
    }
});

test('paid destinations and search respect their own flags', async () => {
    const { doc, enhance } = await render('cfb', {
        'pro': false, 'site-search': false, 'team-leaders': false, 'gop-plus': true, 'game-finder': true,
    });
    enhance();
    expect(doc.querySelector('#task-directory a[href="/games/find"]')?.textContent).toBe('Game Finder (Plus)');
    expect(doc.querySelector('[data-search], [data-task="Professional"], [href*="/leaders/teams"]')).toBeNull();
});

test.each(Object.keys(LEAGUES) as League[])('%s tools search only the current directory and retain plan hints', async league => {
    const { doc, enhance } = await render(league, { 'game-finder': true, 'gop-plus': true });
    expect(toolSearch(doc, 'game finder')).toEqual([]);
    enhance();
    const { urlPrefix, sport } = LEAGUES[league];
    const hits = toolSearch(doc, 'GAME-search');
    expect(hits[0]).toMatchObject({ href: urlPrefix + '/games/find', label: 'Game Finder (Plus)' });
    expect(toolSearch(doc, 'game').length).toBeLessThanOrEqual(3);
    expect(toolSearch(doc, 'a')).toEqual([]);
    expect(toolSearch(doc, 'a c c')).toEqual([]);
    expect(toolSearch(doc, 'account')).toEqual([]);
    if (sport === 'football') {
        expect(toolSearch(doc, 'team stats')[0]).toMatchObject({ href: urlPrefix + '/leaders/teams?season=' + METRIC_YEAR });
        for (const term of ['kicking', 'field goals', 'punters']) {
            expect(toolSearch(doc, term).some(hit => hit.href.startsWith(urlPrefix + '/leaders/special-teams'))).toBe(true);
        }
        expect(toolSearch(doc, 'quarterbacks')[0]?.href).toBe(urlPrefix + '/year/' + METRIC_YEAR + '/players/passing');
        expect(toolSearch(doc, 'compare teams')[0]).toMatchObject({ href: urlPrefix + '/game/matchup' });
        expect(toolSearch(doc, 'saved games')[0]?.href).toBe((urlPrefix || '/') + '#game-pins');
    } else {
        expect(toolSearch(doc, 'saved games')).toEqual([]);
        expect(toolSearch(doc, 'compare teams').some(hit => hit.href.endsWith('/game/matchup'))).toBe(false);
    }
});

test.each(Object.keys(LEAGUES) as League[])('%s prefix is scoped to this directory', async league => {
    const { doc, enhance } = await render(league, { 'game-finder': true });
    enhance();
    const plain = toolSearch(doc, 'game finder');
    expect(plain.length).toBe(1);
    for (const key of Object.keys(LEAGUES)) {
        for (const phrase of [key.toUpperCase() + ': Game finder', 'finder game ' + key, 'game ' + key + ' finder']) {
            expect(toolSearch(doc, phrase)).toEqual(key === league ? plain : []);
        }
    }
    expect(toolSearch(doc, league)).toEqual([]);
    expect(toolSearch(doc, league + 'x game finder')).toEqual([]);
});

test.each(['nfl', 'cfb'] as const)('%s football intents preserve the linked season', async league => {
    const { doc, enhance } = await render(league, { coaches: true });
    enhance();
    const season = LEAGUES[league].urlPrefix + '/year/' + METRIC_YEAR;
    for (const phrase of ['4th down', 'fourth downs']) {
        expect(toolSearch(doc, league + ' ' + phrase)[0]?.href).toBe(season + '/coaches/fourth-downs');
    }
    expect(toolSearch(doc, league + ' EPA rushing')[0]?.href).toBe(season + '/teams/offensive');
    expect(toolSearch(doc, 'stats quarterbacks')[0]?.href).toBe(season + '/players/passing');
    for (const [phrase, route] of [
        ['quarterback stats', 'passing'], ['stats rb', 'rushing'], ['running back stats', 'rushing'],
        ['stats receiver', 'receiving'], ['wr stats', 'receiving'],
    ]) {
        expect(toolSearch(doc, phrase + ' ' + league)[0]?.href).toBe(season + '/players/' + route);
    }
    for (const [abbr, route] of [['QB', 'passing'], ['RB', 'rushing'], ['WR', 'receiving']]) {
        expect(toolSearch(doc, abbr).map(hit => hit.href)).toEqual([season + '/players/' + route]);
        expect(toolSearch(doc, league + ' ' + abbr)[0]?.href).toBe(season + '/players/' + route);
    }
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const input = doc.querySelector<HTMLInputElement>('[data-directory-filter] input')!;
    for (const [phrase, route] of [['QB', 'passing'], ['RB', 'rushing'], ['WR', 'receiving'], ['QBs', 'passing'], ['RBs', 'rushing'], ['WRs', 'receiving'], ['wide receiver', 'receiving'], ['wideout', 'receiving'], ['halfback', 'rushing'], ['tailback', 'rushing'], ['signal caller', 'passing'],
        ['T.E.', 'receiving'], ['tight end', 'receiving'], ['TEs', 'receiving'], ['stats TE', 'receiving'],
        ['FB', 'rushing'], ['HB', 'rushing'], ['fullback', 'rushing'], ['RB carries', 'rushing'],
        ['Q.B. completions', 'passing'], ['WR catches', 'receiving'], ['receptions TE', 'receiving']]) {
        input.value = league + ' ' + phrase;
        input.dispatchEvent(new doc.defaultView!.Event('input'));
        const matches = [...doc.querySelectorAll('#task-sections a:not([hidden])')];
        expect(matches.map(link => link.getAttribute('href'))).toEqual([season + '/players/' + route]);
        expect(toolSearch(doc, input.value)[0]?.href).toBe(season + '/players/' + route);
    }
    expect(toolSearch(doc, 'stats te').map(h => h.href)).toEqual([season + '/players/receiving']);
    expect(toolSearch(doc, 'QB catches')).toEqual([]);
    expect(toolSearch(doc, 'qu')).toEqual([]);
    expect(toolSearch(doc, 'stats quarterb')[0]?.href).toBe(season + '/players/passing');
    expect(toolSearch(doc, league + ' EPA rush')[0]?.href).toBe(season + '/teams/offensive');
    expect(toolSearch(doc, 'stats quarterb ' + league)[0]?.href).toBe(season + '/players/passing');
    expect(toolSearch(doc, 'stats qu')).toEqual([]);
    expect(toolSearch(doc, 'quarterb stats')).toEqual([]);
    expect(toolSearch(doc, 'EPA rushing alien')).toEqual([]);
    expect(toolSearch(doc, league + ' rushing EPA')[0]?.href).toBe(season + '/teams/offensive');
    expect(toolSearch(doc, 'defensive epa')[0]?.href).toBe(season + '/teams/defensive');
    expect(toolSearch(doc, 'lineup rankings')).toEqual([]);
});

test.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s basketball search respects per-board availability', async league => {
    const { doc, enhance } = await render(league, { 'bball-war-boards': true, 'bball-lineup-finder': true });
    enhance();
    for (const [phrase, board] of [['lineup rankings', 'lineups'], ['war', 'value'], ['poe', 'poe'], ['adjusted plus minus', 'impact']]) {
        expect(toolSearch(doc, league + ' ' + phrase).map(hit => hit.href)).toEqual(['/' + league + '/leaderboards?board=' + board]);
    }
    expect(toolSearch(doc, league + ' lineup finder')[0]?.href).toBe('/' + league + '/lineups/find');
    expect(toolSearch(doc, 'build lineup').length).toBe(league === 'nba' ? 1 : 0);
    expect(toolSearch(doc, '4th downs')).toEqual([]);
    for (const abbr of ['QB', 'RB', 'WR', 'TE', 'FB', 'HB']) expect(toolSearch(doc, abbr)).toEqual([]);
});

test('disabled boards cannot be surfaced by an alias or cross-league link', async () => {
    const { doc, enhance } = await render('nba', { 'bball-war-boards': false, 'bball-lineup-finder': false });
    enhance();
    for (const phrase of ['nba player value', 'poe', 'lineup search']) expect(toolSearch(doc, phrase)).toEqual([]);
    const crossLeague = doc.createElement('a');
    crossLeague.href = '/wnba/leaderboards?board=value';
    crossLeague.textContent = 'Player value';
    doc.querySelector('[data-task="Leaders"]')!.appendChild(crossLeague);
    expect(toolSearch(doc, 'nba player value')).toEqual([]);
});

test('tools never revive hidden views or follow links outside the directory', async () => {
    const { doc, enhance } = await render('nfl', { 'scoreboard-pins': false, 'game-finder': false, 'team-leaders': false, 'special-teams-leaders': false });
    enhance();
    for (const phrase of ['saved games', 'game finder', 'havoc', 'field goals']) expect(toolSearch(doc, phrase)).toEqual([]);
    // Keep the baseline board discoverable when the new one is disabled.
    expect(toolSearch(doc, 'team stats')[0]?.href).toBe('/nfl/year/' + METRIC_YEAR + '/teams/differential');
    const group = doc.querySelector('[data-task="Leaders"]')!;
    for (const href of ['//example.org', '/admin', 'https://example.org/tools', 'javascript:void(0)', '/pro/board']) {
        const a = doc.createElement('a');
        a.href = href;
        a.textContent = 'Unsafe';
        group.appendChild(a);
    }
    expect(toolSearch(doc, 'unsafe')).toEqual([]);
});

test.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s footer and tools keep their league and board', async league => {
    const url = 'https://gameonpaper.com/' + league + '/teams?admin_view=preview';
    const footer = await container.renderToString(Footer, {
        request: new Request(url), locals: renderLocals({ league, preview: true }),
    });
    const links = [...new JSDOM(footer).window.document.querySelectorAll('a')].map(a => a.getAttribute('href'));
    for (const path of ['/teams', '/scoreboard']) expect(links).toContain('/' + league + path + '?admin_view=preview');
    expect(links).not.toContain('/nfl/standings');
    expect(links).not.toContain('https://collegefootballdata.com');
    const { doc, enhance, original } = await render(league);
    enhance();
    for (const [term, path] of [
        ['team stats', 'board=teams&group=ratings'], ['pace', 'board=teams&group=flow'],
        ['strength of schedule', 'board=teams&group=strength'], ['+/-', 'board=impact'],
    ]) {
        const hit = toolSearch(doc, term).find(h => h.href.includes(path));
        expect(hit?.href).toBe('/' + league + '/leaderboards?' + path);
        expect(original.some(a => a.getAttribute('href') === hit?.href)).toBe(true);
    }
    doc.querySelector<HTMLButtonElement>('#task-strip [data-open="Directory"]')!.click();
    const field = doc.querySelector<HTMLInputElement>('[data-directory-filter] input')!;
    field.value = 'strength of schedule';
    field.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
    const visible = [...doc.querySelectorAll<HTMLAnchorElement>('#task-sections a')].filter(a => !a.closest('[hidden]'));
    expect(visible.map(a => a.getAttribute('href'))).toEqual(['/' + league + '/leaderboards?board=teams&group=strength']);
});

test('basketball aliases never reveal a withheld board or a different league', async () => {
    const { doc, enhance } = await render('nba', { 'bball-leaderboards-v2': false });
    enhance();
    expect(toolSearch(doc, '+/-')).toEqual([]);
    expect(toolSearch(doc, 'wnba team stats')).toEqual([]);
    const { rankHits } = await import('../src/utils/search');
    const players = ['cfb', 'nba', 'wnba', 'nfl'].map(league => ({ league, label: 'Example', id: 101, type: 'player' }));
    const hits = rankHits(players, { basketball: 'nba', players: true, nfl: true });
    expect(hits).toHaveLength(1);
    expect(hits[0].href).toMatch(/^\/nba\//);
});

test('all pages search keeps the chosen board, query and league', () => {
    const url = 'https://gameonpaper.com/nba/pages';
    const path = '/leaderboards?group=flow&board=teams&season=2026';
    const links = ['nba', 'wnba'].map(l => '<li><a href="/' + l + path + '">Game flow</a></li>');
    const doc = new JSDOM('<main id="all-pages"><section><h2>Teams</h2><ul>' + links.join('') + '</ul></section></main>', { url }).window.document;
    expect(toolSearch(doc, 'pace', { doc, league: 'nba' }).map(hit => hit.href)).toEqual(['/nba' + path]);
});
