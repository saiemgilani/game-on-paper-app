/**
 * 'live-score-push' (ACC-2026-0458): an open football game page hears the score, clock and status seconds after ESPN has them, from
 * the game's Durable Object (resources/liveGame.ts). It is on top of the page's own refresh (utils/liveRefresh.ts), which goes
 * on once a minute: when the connection can't be made or drops, that refresh is all the page has, as before.
 *
 * Every message is the whole line, so one that is lost or late needs no catching up.
 */
import { DELAY_CHOICES, heldSwaps, readDelay, watchDelay } from '../basketball/broadcastDelay';
import { selectElement } from './selectElement';

export interface LiveLine {
    /** the producer's publish order; a line is dropped unless it is above the one held */
    seq: number;
    /** when the producer published it, epoch ms */
    ts: number;
    status: 'pre' | 'in' | 'post';
    /** ESPN's own words: "7:32 - 3rd Quarter", "Halftime", "Final/OT" */
    detail: string | null;
    home: number;
    away: number;
}

const PING_MS = 45_000;
/** the longest wait between tries: a game the writer doesn't cover is asked about this often */
const RETRY_MS = 5 * 60_000;

const whole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** A reconnect can repeat a snapshot. Allow a later correction to a final, but never reopen a game. */
export function advancesLine(previous: LiveLine, next: LiveLine): boolean {
    // Publication times can tie. A higher sequence must not replay an
    // earlier snapshot, even if it claims the game has finished.
    return next.seq > previous.seq && next.ts >= previous.ts
        && (previous.status === 'pre' || next.status === previous.status || next.status === 'post');
}

/** What a page is sent, from the body sdv-db's live writer posts (docs/api-tiers.md there, "Publish hook"); null: not one, or another game's. */
export function lineOf(body: any, league: string, id: string): LiveLine | null {
    const { seq, ts, state } = body ?? {};
    const { status, status_detail: detail = null, home_score: home, away_score: away } = state ?? {};
    if (state?.league !== league || state.game_id !== id || ![seq, ts, home, away].every(whole) || !['pre', 'in', 'post'].includes(status)) return null;
    return { seq, ts, status, detail: typeof detail === 'string' ? detail.slice(0, 80) : null, home, away };
}

/** The header's texts a line changes, each with what it becomes: GameTitle.astro's two numbers, whichever names are links, and the status. */
function* changes(doc: Document, line: LiveLine): Generator<[Text, string]> {
    // A regular page refresh may already have replaced the live header with a final.
    if (![...doc.querySelectorAll('.blog-header p')].some((p) => p.textContent?.startsWith('LIVE - '))) return;
    for (const h1 of doc.querySelectorAll('.blog-header h1')) {
        const texts: Text[] = [];
        const walk = (n: Node) => { for (const c of n.childNodes) if (c.nodeType === 3) texts.push(c as Text); else walk(c); };
        walk(h1);
        // "Away 14 @ " and " 7" are one text when neither name is a link
        const mid = texts.find((t) => t.data.includes(' @ ')), tail = texts.at(-1);
        const away = (s: string) => s.replace(/(?: \d+)? @ /, ` ${line.away} @ `), home = (s: string) => s.replace(/ \d+\s*$/, ` ${line.home}`);
        if (mid && mid === tail) yield [mid, home(away(mid.data))];
        else { if (mid) yield [mid, away(mid.data)]; if (tail) yield [tail, home(tail.data)]; }
    }
    // Between quarters ESPN's words can already name the next one. A final must clear the live label even without a detail.
    const detail = line.detail && !line.detail.startsWith('End of ') ? line.detail : null;
    if (!detail && line.status !== 'post') return;
    for (const p of doc.querySelectorAll('.blog-header p')) {
        const text = p.firstChild as Text | null;
        if (text?.nodeType === 3 && text.data.startsWith('LIVE - ')) yield [text, line.status === 'post' ? detail ?? 'Final' : `LIVE - ${detail}`];
    }
}

/** How far into the game ESPN's words are, in no unit: "7:11 - Q2", "7:11 - 2nd Quarter", "Halftime", "End of OT", "0:00 - 2OT". NaN: they don't say. */
export function playedTo(words: string): number {
    if (/Halftime/.test(words)) return 2001; // a break is after its quarter's 0:00
    const [, min, sec, q, nth, ot] = /(?:(\d+):(\d\d) - |End of )(?:Q(\d)|(\d)\w\w Quarter|(\d*)OT)/.exec(words) ?? [];
    const period = q || nth ? Number(q ?? nth) : ot === undefined ? NaN : 4 + Number(ot || 1);
    return period * 1000 - (min ? Number(min) * 60 + Number(sec) : -1);
}

/**
 * Whether the page as the server drew it has the game further on than the line: a later clock, or points at the same one that the
 * line lacks. A page that doesn't say it is live (a final, a delay) is past every line.
 */
function pageAhead(doc: Document, line: LiveLine): boolean {
    const status = [...doc.querySelectorAll('.blog-header p')].find((p) => p.textContent!.startsWith('LIVE - '));
    if (!status) return true;
    const at = playedTo(status.textContent!), lineAt = playedTo(line.detail ?? '');
    const [, away, home] = / (\d+) @ .* (\d+)\s*$/.exec(doc.querySelector('.blog-header h1')?.textContent?.replace(/\s+/g, ' ') ?? '') ?? [];
    return lineAt < at || (lineAt === at && (line.home < Number(home) || line.away < Number(away)));
}

/**
 * Shows each line it is given in the page's header while that line is newer than the page's own data: a render dates itself
 * ("Updated 7:32 PM"), and one that doesn't is left alone. The server's own words go back in before the page takes a render
 * (utils/liveRefresh.ts), so a score that was taken back is not left standing, and the line goes on again if it is still the newer.
 *
 * ponytail: both times are when the work was done, not when ESPN was read: about 7 seconds later for a render, 2 to 7 for a line,
 * and a minute or more for a line on a full slate, when the writer has games waiting. So a line the page is already past
 * (pageAhead) is left out too; a score taken back at the same clock then waits for the next render. For an exact order, stamp
 * both with when ESPN was read.
 */
export function headerLine(doc: Document) {
    let line: LiveLine | undefined;
    let was: [Text, string][] = [];
    const undo = () => { for (const [text, data] of was) text.data = data; was = []; };
    const show = () => {
        undo();
        const built = Date.parse(doc.querySelector('[data-flag="game-updated-stamp"] time')?.getAttribute('datetime') ?? '');
        // A newer poll can still carry a live snapshot. Keep a pushed final until the final page takes over.
        if (!line || line.status === 'pre' || !Number.isFinite(built) || (line.status !== 'post' && (line.ts <= built || pageAhead(doc, line)))) return;
        for (const [text, data] of [...changes(doc, line)]) { was.push([text, text.data]); text.data = data; }
    };
    doc.addEventListener('gop:refreshing', undo);
    doc.addEventListener('gop:refreshed', show);
    return Object.assign((next: LiveLine) => { line = next; show(); }, {
        stop() {
            doc.removeEventListener('gop:refreshing', undo);
            doc.removeEventListener('gop:refreshed', show);
        },
    });
}

// The wire format is flat, unlike the producer hook. Drop malformed
// snapshots before they can advance the sequence or enter a delayed queue.
function receivedLine(data: unknown): LiveLine | null {
    if (typeof data !== 'string') return null;
    try {
        const { seq, ts, status, detail, home, away } = JSON.parse(data);
        if (![seq, ts, home, away].every(whole) || !['pre', 'in', 'post'].includes(status)
            || !(detail === null || typeof detail === 'string')) return null;
        return { seq, ts, status, detail: detail?.slice(0, 80) ?? null, home, away };
    } catch { return null; }
}

/** Keeps a connection to `url` and hands over each line. Answers a stop. */
export function listen(url: string, got: (line: LiveLine) => void, Socket: typeof WebSocket = WebSocket) {
    let ws: WebSocket | undefined, timer: ReturnType<typeof setTimeout>, beat: ReturnType<typeof setInterval>;
    let tries = 0, heard = false, lastContact = 0, lastTick = 0;
    const contact = () => {
        lastContact = Date.now();
        lastTick = performance.now();
    };
    const drop = () => {
        clearInterval(beat);
        clearTimeout(timer);
        if (!ws) return;
        const socket = ws;
        ws = undefined;
        socket.onclose = socket.onerror = socket.onmessage = null;
        try { socket.close(); } catch { /* teardown must still cancel the score queue */ }
    };
    const again = () => {
        drop();
        // spread out, so a deploy that drops everyone does not bring them all back in one second
        timer = setTimeout(open, Math.min(RETRY_MS, 1000 * 2 ** ++tries) * (0.5 + Math.random()));
    };
    const open = () => {
        // Browsers can refuse a connection synchronously. Page refresh
        // must keep working and the regular reconnect backoff still applies.
        try { ws = new Socket(url); } catch { again(); return; }
        contact();
        const socket = ws;
        // An error may precede close, and an old event may already be queued.
        socket.onclose = socket.onerror = () => { if (ws === socket) again(); };
        socket.onmessage = ({ data }) => {
            if (ws !== socket) return;
            const line = data === 'pong' ? null : receivedLine(data);
            if (!line && data !== 'pong') return;
            heard = true;
            contact();
            tries = 0;
            if (line) got(line);
        };
        heard = true; // the first beat asks, the next one checks
        beat = setInterval(() => {
            if (!heard) { again(); return; } // a phone that changed networks: the socket never says it closed
            heard = false;
            if (ws!.readyState === 1) {
                try { ws!.send('ping'); } catch { again(); }
            }
        }, PING_MS);
    };
    open();
    return Object.assign(drop, {
        // Some phone browsers pause timers without a freeze event. Don't
        // wait two more beats to replace a silent socket on return. Leave
        // active reconnect backoff or a recently heard socket alone.
        check() {
            // Wall time keeps advancing on phones that pause the monotonic
            // clock during sleep. A backwards wall-clock adjustment, on the
            // other hand, must not mask a full beat of elapsed running time.
            if (ws && (ws.readyState >= 2 || Math.max(Date.now() - lastContact, performance.now() - lastTick) >= PING_MS)) {
                drop();
                open();
            }
        },
    });
}

/** What LivePush.astro runs. The reader's broadcast delay holds a pushed score as it holds a render. */
export function startLivePush(doc: Document, getStore: () => Pick<Storage, 'getItem'>, Socket?: typeof WebSocket): () => void {
    const path = doc.getElementById('live-push')?.dataset.path;
    // Replaced markup can belong to a previous game. A mismatched stream
    // would put another game's score into this header until the next refresh.
    const game = /^\/api\/live\/(cfb|nfl)\/(\d+)$/.exec(path ?? '');
    if (!game) return () => {};
    const route = /^\/(?:(cfb|nfl)\/)?game\/(\d+)\/?$/.exec(doc.location.pathname);
    if (route && ((route[1] ?? 'cfb') !== game[1] || route[2] !== game[2])) return () => {};
    const picker = selectElement(doc, '[data-broadcast-delay] select');
    // the saved choice too: the picker shows it only once LiveRefresh.astro's script has run
    const delay = () => {
        if (!picker) return 0;
        const local = Number(picker.value);
        return Math.max(DELAY_CHOICES.includes(local) ? local : 0, readDelay(getStore));
    };
    const header = headerLine(doc);
    const held = heldSwaps(delay, header);
    let changed: ReturnType<typeof setTimeout>;
    const reschedule = () => { clearTimeout(changed); changed = setTimeout(held.check); };
    picker?.addEventListener('change', reschedule); // once the choice is saved
    // Keep the last accepted sequence across connections, including scores still in the delay queue.
    let latest: LiveLine | undefined;
    const url = doc.location.origin.replace(/^http/, 'ws') + path;
    const receive = (next: LiveLine) => {
        if (latest && !advancesLine(latest, next)) return;
        latest = next;
        held.add(next);
    };
    // Phone network switches and history restores can leave an old socket
    // half-open. Keep sequence and broadcast delay across the new connection.
    const view = doc.defaultView;
    let offline = view?.navigator.onLine === false, hidden = false, frozen = false;
    let disconnect = offline ? undefined : listen(url, receive, Socket);
    const update = (event: Event) => {
        if (event.type === 'offline' || event.type === 'online') offline = event.type === 'offline';
        else {
            // A tab can be suspended without a history transition. Recheck
            // on foreground, but only pageshow can undo pagehide.
            if (event.type === 'visibilitychange' && doc.visibilityState !== 'visible') return;
            if (event.type === 'pagehide' || event.type === 'pageshow') hidden = event.type === 'pagehide';
            // The browser can freeze a tab without changing network status.
            // A resume from the back/forward cache still waits for pageshow.
            if (event.type === 'freeze') frozen = true;
            if (event.type === 'resume' || event.type === 'pageshow') frozen = false;
            if (!hidden && !frozen) offline = view?.navigator.onLine === false;
        }
        if (offline || hidden || frozen) {
            disconnect?.();
            disconnect = undefined;
        } else if (!disconnect) {
            disconnect = listen(url, receive, Socket);
        } else if (event.type === 'visibilitychange' || event.type === 'online' ||
            event.type === 'resume' || event.type === 'pageshow') {
            // A phone may only report the return of connectivity. Check
            // for a missed heartbeat before trusting the prior connection.
            disconnect.check();
        }
    };
    const unwatch = picker && watchDelay(picker, getStore, reschedule);
    const lifecycle = ['visibilitychange', 'freeze', 'resume'];
    for (const event of lifecycle) doc.addEventListener(event, update);
    const events = ['offline', 'online', 'pagehide', 'pageshow'];
    for (const event of events) view?.addEventListener(event, update);
    return () => {
        disconnect?.();
        clearTimeout(changed);
        held.cancel();
        header.stop();
        unwatch?.();
        picker?.removeEventListener('change', reschedule);
        for (const event of lifecycle) doc.removeEventListener(event, update);
        for (const event of events) view?.removeEventListener(event, update);
    };
}
