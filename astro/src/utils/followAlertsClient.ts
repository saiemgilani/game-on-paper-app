/**
 * The browser half of 'follow-alerts' (ACC-2026-0612): fills in the checkboxes of components/FollowAlerts.astro from the
 * reader's account, keeps each change on it (/plus/api/alerts), and turns this browser's notifications on or off. Nothing
 * is asked for until the reader opens the control, so a page view by anyone costs no request.
 */
import { b64urlToBytes, subscriptionId } from './webPush';

export interface PushBrowser {
    /** can this browser get a push at all (iOS only in a Home Screen app) */
    supported: boolean;
    permission(): NotificationPermission;
    /** registers the worker and gives back this browser's subscription, if it has one */
    current(): Promise<PushSubscription | null>;
    /** asks for permission and subscribes: call it straight from the tap, with nothing awaited before it */
    subscribe(key: string): Promise<PushSubscription>;
}

/** This browser's own push. */
export function browserPush(): PushBrowser {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && (!ios || standalone);
    let reg: ServiceWorkerRegistration | null = null, now: PushSubscription | null = null;
    return {
        supported,
        permission: () => (supported ? Notification.permission : 'denied'),
        async current() {
            if (!supported) return null;
            await navigator.serviceWorker.register('/sw.js');
            reg = await navigator.serviceWorker.ready;
            now = await reg.pushManager.getSubscription();
            return now;
        },
        async subscribe(key) {
            const appKey = b64urlToBytes(key), held = now?.options.applicationServerKey;
            const same = !!held && held.byteLength === appKey.length && new Uint8Array(held).every((x, i) => x === appKey[i]);
            // made under a key pair since replaced: it can't be pushed to
            if (now && !same) { await now.unsubscribe().catch(() => false); now = null; }
            if (!reg) throw new Error('notifications are not ready in this browser yet');
            now = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
            return now;
        },
    };
}

interface Answer { revision: string; follows: { league: string; kind: string; id: string; on: string[] }[]; devices: string[]; key: string | null; sending: boolean }
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** An admin's per-request flags reach the API too; the server reads them only for an admin. */
function apiUrl(here: string): string {
    const from = new URL(here).searchParams, q = new URLSearchParams();
    for (const p of ['admin_view', 'flags']) { const v = from.get(p); if (v) q.set(p, v); }
    return `/plus/api/alerts${q.size ? `?${q}` : ''}`;
}

export function initFollowAlerts(root: HTMLElement, push: PushBrowser, fetcher: Fetch = (u, i) => fetch(u, i), here = location.href): void {
    const url = apiUrl(here);
    const sets = [...root.querySelectorAll<HTMLFieldSetElement>('fieldset[data-alert-follow]')];
    const device = root.querySelector<HTMLButtonElement>('[data-alerts-device]');
    const status = root.querySelector<HTMLElement>('[data-alerts-status]');
    const plus = root.querySelector<HTMLElement>('[data-alerts-plus]');
    const say = (text: string) => { if (status) status.textContent = text; };
    let key: string | null = null, deviceOn = false, sub: PushSubscription | null = null;
    let locked = false, deviceReady = false;
    let subRead: Promise<void> | null = null;

    const boxes = (set: HTMLFieldSetElement) => [...set.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const followOf = (set: HTMLFieldSetElement) => {
        const { league = '', kind = '', id = '', name = '' } = set.dataset;
        return { league, kind, id, name, on: boxes(set).filter((b) => b.checked).map((b) => b.value) };
    };

    let kept: Answer | null = null, waiting = 0;
    /** The boxes as the account has them, unless the reader has since changed one and that is still on its way. */
    const tick = () => {
        if (!kept || waiting) return;
        for (const set of sets) {
            const f = followOf(set), on = kept.follows.find((x) => x.league === f.league && x.kind === f.kind && x.id === f.id)?.on ?? [];
            for (const b of boxes(set)) b.checked = on.includes(b.value);
            set.disabled = false;
        }
    };
    const show = async (a: Answer) => {
        kept = a;
        key = a.key;
        tick();
        const mine = sub ? await subscriptionId(sub.endpoint) : null;
        // Stopping an existing device needs only its endpoint. Permission and
        // the server's current signing key are needed for enrollment, not removal.
        deviceOn = mine !== null && a.devices.includes(mine);
        const canEnroll = deviceReady && push.supported && key && push.permission() !== 'denied';
        const any = a.follows.length > 0;
        if (device) {
            device.classList.toggle('d-none', !deviceOn && !canEnroll);
            device.textContent = deviceOn ? 'Stop alerts in this browser' : 'Get alerts in this browser';
        }
        if (!a.sending) say('Alerts are not being sent yet. Your choices are saved for when they are.');
        else if (deviceOn && push.permission() === 'granted') say('Alerts come to this browser.');
        else if (push.supported && push.permission() === 'denied') say('Notifications are blocked for this site in your browser settings.');
        else if (!push.supported) say('This browser can’t get alerts. On an iPhone or iPad, add the site to your Home Screen and open it there.');
        else say(canEnroll && any && !a.devices.length ? 'One more step: get alerts in this browser.' : '');
    };

    const call = async (body?: Record<string, unknown>): Promise<Answer | null> => {
        const revision = kept?.revision ?? '';
        const send = () => fetcher(url, body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Alerts-Revision': revision }, credentials: 'same-origin', body: JSON.stringify({ edit: body }) }
            : { credentials: 'same-origin' });
        let res = await send();
        // the account's record takes one write a second
        if (body && res.status === 503) { await new Promise((r) => setTimeout(r, 1200)); res = await send(); }
        const answer = res.ok ? await res.json() as Answer : null;
        if (res.status === 401 || res.status === 412 || (res.ok && (!answer?.revision || (body && answer.revision !== revision)))) {
            // A queued edit must not be replayed after a change of account.
            locked = true;
            kept = null;
            key = null;
            deviceOn = false;
            for (const set of sets) {
                set.disabled = true;
                for (const box of boxes(set)) box.checked = false;
            }
            if (res.status === 401) plus?.classList.remove('d-none');
            device?.classList.add('d-none');
            say(res.status === 401 ? '' : 'Reload this page to check your account before changing alerts.');
            return null;
        }
        if (!res.ok) {
            const why = await res.json().then((j: unknown) => (j as { error?: unknown } | null)?.error, () => null);
            throw new Error(res.status === 409 && typeof why === 'string' ? why : 'Not saved. Try again in a moment.');
        }
        return answer;
    };

    // one request at a time, in the order the reader made the changes
    let queue: Promise<void> = Promise.resolve();
    const run = (body?: Record<string, unknown>) => {
        waiting++;
        queue = queue.then(async () => {
            if (locked) { waiting--; return; }
            try {
                const a = await call(body).finally(() => { waiting--; });
                if (a) await show(a); else tick();
            } catch (e) {
                tick();  // back to what is kept
                say(body && e instanceof Error ? e.message : 'Your alerts could not be read. Close this and open it again.');
            }
        });
        return queue;
    };

    let loaded = false;
    const load = () => {
        if (locked) return;
        // Reopening can retry a failed browser lookup even after account data loaded.
        subRead ??= push.current().then((s) => {
            sub = s;
            deviceReady = true;
            // The account read may have won the timeout. Reconcile a late device
            // lookup on the same queue, without repeating the account request.
            if (kept) queue = queue.then(async () => {
                if (!kept) return;
                try { await show(kept); }
                catch { say('This browser’s alerts could not be checked.'); }
            });
        }, (e) => {
            subRead = null;
            console.warn('alerts: service worker', e);
        });
        if (loaded) return;
        loaded = true;
        // a worker that never gets ready must not hold up the checkboxes
        void Promise.race([subRead, new Promise((r) => setTimeout(r, 3000))]).then(() => run())
            .then(() => { if (sets.some((s) => s.disabled) && plus?.classList.contains('d-none') !== false) loaded = false; });
    };

    for (const set of sets) set.addEventListener('change', () => { void run({ action: 'follow', ...followOf(set) }); });
    device?.addEventListener('click', () => {
        if (deviceOn && sub) { void run({ action: 'remove-device', endpoint: sub.endpoint }); return; }
        if (!key || !deviceReady || !push.supported || push.permission() === 'denied') return;
        // straight from the tap: Safari gives the permission prompt to nothing later
        device.disabled = true;
        push.subscribe(key).then((s) => { if (locked) return; sub = s; return run({ action: 'device', subscription: s.toJSON() }); }, (e) => {
            if (locked) return;
            say(push.permission() === 'denied' ? 'Notifications are blocked for this site in your browser settings.' : 'This browser did not turn notifications on. Try again.');
            console.warn('alerts: subscribe', e);
        }).finally(() => { device.disabled = false; });
    });

    if (root instanceof HTMLDetailsElement) {
        root.addEventListener('toggle', () => { if (root.open) load(); });
        if (root.open) load();
    } else load();
}
