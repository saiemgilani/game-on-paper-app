// @vitest-environment jsdom
// The browser half of 'follow-alerts' (utils/followAlertsClient.ts) against a stand-in for /plus/api/alerts.
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { initFollowAlerts, type PushBrowser } from '../src/utils/followAlertsClient';
import { subscriptionId } from '../src/utils/webPush';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/me';
const sub = { endpoint: ENDPOINT, toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } }) } as unknown as PushSubscription;
let account: { follows: any[]; devices: string[]; key: string | null; sending: boolean }, answers: number[], calls: [string, any][];
let revision: string;
const fetcher = async (url: string, init?: RequestInit) => {
    const payload = init?.body ? JSON.parse(String(init.body)) : null;
    // A rolled-back API dispatches on a top-level action and ignores the revision.
    if (payload) expect(Object.keys(payload)).toEqual(['edit']);
    const body = payload?.edit ?? null;
    calls.push([url, body]);
    if (body && new Headers(init?.headers).get('X-Alerts-Revision') !== revision) return Response.json({ ok: false }, { status: 412 });
    const status = answers.shift() ?? 200;
    if (status !== 200) return Response.json({ ok: false, error: 'You can follow up to 50 teams and players.' }, { status });
    if (body?.action === 'follow') account.follows = [...account.follows.filter((f) => f.id !== body.id), ...(body.on.length ? [body] : [])];
    if (body?.action === 'device') account.devices = [await subscriptionId(body.subscription.endpoint)];
    if (body?.action === 'remove-device') account.devices = [];
    return Response.json({ ok: true, revision, ...account });
};
const push = (o: Partial<PushBrowser> & { held?: PushSubscription | null } = {}): PushBrowser =>
    ({ supported: true, permission: () => 'granted', current: async () => o.held ?? null, subscribe: async () => sub, ...o });
const page = () => {
    document.body.innerHTML = `<details data-alerts><summary>Alerts</summary><div>
        <fieldset disabled data-alert-follow data-league="nba" data-kind="player" data-id="1629008" data-name="Michael Porter Jr.">
            <input type="checkbox" value="status"><input type="checkbox" value="high"></fieldset>
        <button data-alerts-device class="d-none"></button><p data-alerts-status></p><p data-alerts-plus class="d-none">Plus</p></div></details>`;
    const root = document.querySelector('details')!;
    const box = (v: string) => root.querySelector<HTMLInputElement>(`[value="${v}"]`)!;
    return { root, box, set: root.querySelector('fieldset')!, button: root.querySelector('button')!, status: root.querySelector('[data-alerts-status]')!, plus: root.querySelector('[data-alerts-plus]')! };
};
const start = async (b = push(), here = 'https://gameonpaper.com/nba/players/1629008') => {
    const p = page();
    initFollowAlerts(p.root, b, fetcher, here);
    p.root.open = true;  // jsdom fires `toggle` itself
    await vi.waitFor(() => expect(p.set.disabled && p.plus.classList.contains('d-none') && !p.status.textContent).toBe(false));
    return p;
};
const tick = (b: HTMLInputElement) => { b.checked = !b.checked; b.dispatchEvent(new Event('change', { bubbles: true })); };
beforeEach(() => { account = { follows: [], devices: [], key: 'BKey', sending: true }; revision = 'first'; answers = []; calls = []; vi.useRealTimers(); });

describe('opening it', () => {
    test('a page view asks for nothing until it is opened, then shows what is kept', async () => {
        account.follows = [{ league: 'nba', kind: 'player', id: '1629008', on: ['high'] }];
        const p = page();
        initFollowAlerts(p.root, push(), fetcher, 'https://gameonpaper.com/x');
        await Promise.resolve();
        expect(calls).toEqual([]);
        p.root.open = true;
        await vi.waitFor(() => expect(p.set.disabled).toBe(false));
        expect([p.box('status').checked, p.box('high').checked]).toEqual([false, true]);
        await vi.waitFor(() => expect(p.status.textContent).toBe('One more step: get alerts in this browser.'));
        expect(p.button.classList.contains('d-none')).toBe(false);
    });
    test('a reader without Plus sees what it takes, with the boxes still locked', async () => {
        answers = [401];
        const p = await start();
        expect(p.plus.classList.contains('d-none')).toBe(false);
        expect(p.set.disabled).toBe(true);
        expect(p.button.classList.contains('d-none')).toBe(true);
    });
    test('reopening retries a failed browser lookup without reading the account again', async () => {
        account.devices = [await subscriptionId(ENDPOINT)];
        const current = vi.fn<PushBrowser['current']>().mockRejectedValueOnce(new Error('lookup')).mockResolvedValue(sub);
        const subscribe = vi.fn(async () => sub);
        const p = await start(push({ current, subscribe }));
        expect(p.button.classList.contains('d-none')).toBe(true);
        p.root.open = false;
        p.root.open = true;
        p.root.dispatchEvent(new Event('toggle'));
        await vi.waitFor(() => expect(p.button.textContent).toBe('Stop alerts in this browser'));
        expect(p.button.classList.contains('d-none')).toBe(false);
        expect(current).toHaveBeenCalledTimes(2);
        expect(calls).toHaveLength(1);
        expect(subscribe).not.toHaveBeenCalled();
    });
    test('a failed read says so and is tried again on the next open', async () => {
        answers = [500];
        const p = await start();
        expect(p.status.textContent).toContain('could not be read');
        p.root.dispatchEvent(new Event('toggle'));
        await vi.waitFor(() => expect(p.set.disabled).toBe(false));
    });
    test('while sending is off it says so, and an admin\'s flags go with the request', async () => {
        account.sending = false;
        const p = await start(push(), 'https://gameonpaper.com/nba/players/1?flags=follow-alerts&admin_view=1&season=2');
        await vi.waitFor(() => expect(p.status.textContent).toContain('not being sent yet'));
        expect(calls[0][0]).toBe('/plus/api/alerts?admin_view=1&flags=follow-alerts');
    });
    test('a browser that can\'t get a push has no button', async () => {
        const p = await start(push({ supported: false, permission: () => 'denied' }));
        await vi.waitFor(() => expect(p.status.textContent).toContain('can’t get alerts'));
        expect(p.button.classList.contains('d-none')).toBe(true);
    });
});

describe('changing it', () => {
    test('a box is kept at once with everything ticked, in order', async () => {
        const p = await start();
        tick(p.box('status')); tick(p.box('high')); tick(p.box('status'));
        await vi.waitFor(() => expect(calls).toHaveLength(4));
        expect(calls.slice(1).map(([, b]) => b.on)).toEqual([['status'], ['status', 'high'], ['high']]);  // no answer put a box back mid-way
        expect(calls.at(-1)![1]).toEqual({ action: 'follow', league: 'nba', kind: 'player', id: '1629008', name: 'Michael Porter Jr.', on: ['high'] });
        await vi.waitFor(() => expect(account.follows).toHaveLength(1));
        expect([p.box('status').checked, p.box('high').checked]).toEqual([false, true]);
    });
    test('a busy account is asked once more; a full one gives its reason and puts the box back', async () => {
        const p = await start();
        answers = [503];
        tick(p.box('status'));
        await vi.waitFor(() => expect(account.follows).toHaveLength(1), 3000);
        answers = [409];
        tick(p.box('high'));
        await vi.waitFor(() => expect(p.status.textContent).toContain('up to 50'));
        expect(p.box('high').checked).toBe(false);
    });
    test('a late subscription lookup shows the saved device without asking to subscribe again', async () => {
        account.devices = [await subscriptionId(ENDPOINT)];
        const p = page();
        let resolve!: (s: PushSubscription) => void;
        const pending = new Promise<PushSubscription>((done) => { resolve = done; });
        vi.useFakeTimers();
        try {
            initFollowAlerts(p.root, push({ current: () => pending }), fetcher);
            p.root.open = true;
            p.root.dispatchEvent(new Event('toggle'));
            await vi.advanceTimersByTimeAsync(3100);
            expect(p.set.disabled).toBe(false);
            expect(p.button.classList.contains('d-none')).toBe(true);
            resolve(sub);
        } finally {
            vi.useRealTimers();
        }
        await vi.waitFor(() => expect(p.button.textContent).toBe('Stop alerts in this browser'));
        expect(calls).toHaveLength(1);
        expect(p.button.classList.contains('d-none')).toBe(false);
    });
    test('an account retry reuses the in-flight browser lookup', async () => {
        const p = page();
        const current = vi.fn(() => new Promise<PushSubscription | null>(() => {}));
        answers = [500, 200];
        vi.useFakeTimers();
        try {
            initFollowAlerts(p.root, push({ current }), fetcher);
            p.root.open = true;
            p.root.dispatchEvent(new Event('toggle'));
            await vi.advanceTimersByTimeAsync(3100);
            expect(p.status.textContent).toContain('could not be read');
            p.root.open = false;
            p.root.open = true;
            p.root.dispatchEvent(new Event('toggle'));
            await vi.advanceTimersByTimeAsync(3100);
            expect(p.set.disabled).toBe(false);
            expect(calls).toHaveLength(2);
            expect(current).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
    test('losing access clears the previous choices and drops queued writes', async () => {
        account.follows = [{ league: 'nba', kind: 'player', id: '1629008', on: ['high'] }];
        const p = await start();
        answers = [401];
        tick(p.box('status'));
        tick(p.box('high'));
        await vi.waitFor(() => expect(p.set.disabled).toBe(true));
        expect(p.plus.classList.contains('d-none')).toBe(false);
        expect(p.button.classList.contains('d-none')).toBe(true);
        expect([p.box('status').checked, p.box('high').checked]).toEqual([false, false]);
        expect(calls).toHaveLength(2); // initial read and the refused edit
    });
    test('a valid second account during a busy retry cannot receive the edit or queued changes', async () => {
        account.follows = [{ league: 'nba', kind: 'player', id: '1629008', on: ['high'] }];
        const p = await start();
        answers = [503];
        tick(p.box('status'));
        tick(p.box('high'));
        await vi.waitFor(() => expect(calls).toHaveLength(2));
        revision = 'second';
        account.follows = [];
        await vi.waitFor(() => expect(p.set.disabled).toBe(true), 3000);
        expect(p.plus.classList.contains('d-none')).toBe(true);
        expect(p.button.classList.contains('d-none')).toBe(true);
        expect(p.status.textContent).toContain('Reload');
        expect([p.box('status').checked, p.box('high').checked]).toEqual([false, false]);
        expect(account.follows).toEqual([]);
        expect(calls).toHaveLength(3); // read, busy write, refused retry
    });
    test.each(['denied', 'no-key'])('a registered device can still be removed with %s', async (condition) => {
        account.devices = [await subscriptionId(ENDPOINT)];
        if (condition === 'no-key') { account.key = null; account.sending = false; }
        const subscribe = vi.fn(async () => sub);
        const p = await start(push({ held: sub, permission: () => condition === 'denied' ? 'denied' : 'granted', subscribe }));
        await vi.waitFor(() => expect(p.button.textContent).toBe('Stop alerts in this browser'));
        expect(p.status.textContent).not.toBe('Alerts come to this browser.');
        expect(p.button.classList.contains('d-none')).toBe(false);
        p.button.click();
        await vi.waitFor(() => expect(p.button.classList.contains('d-none')).toBe(true));
        expect(account.devices).toEqual([]);
        expect(calls.at(-1)![1]).toEqual({ action: 'remove-device', endpoint: ENDPOINT });
        expect(subscribe).not.toHaveBeenCalled();
    });
    test('the button turns this browser on, then off', async () => {
        const p = await start();
        p.button.click();
        await vi.waitFor(() => expect(p.button.textContent).toBe('Stop alerts in this browser'));
        expect(calls.at(-1)![1]).toEqual({ action: 'device', subscription: { endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } } });
        expect(p.status.textContent).toBe('Alerts come to this browser.');
        p.button.click();
        await vi.waitFor(() => expect(p.button.textContent).toBe('Get alerts in this browser'));
        expect(account.devices).toEqual([]);
    });
    test('a refused permission is said, not saved', async () => {
        let permission: NotificationPermission = 'default';
        const p = await start(push({ permission: () => permission, subscribe: async () => { permission = 'denied'; throw new DOMException('no', 'NotAllowedError'); } }));
        p.button.click();
        await vi.waitFor(() => expect(p.status.textContent).toContain('blocked'));
        expect(calls).toHaveLength(1);
        expect(p.button.disabled).toBe(false);
    });
});
