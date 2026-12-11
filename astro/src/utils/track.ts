// Feature and funnel events sent from the browser: Plausible's custom event of the same name, and a
// gop.client_event row through /api/client-log (tier, and type 'feature:<tier>'; the server reads the tier from the session
// and keeps no address, ip or user agent). The names are FEATURE_EVENTS in utils/telemetry.ts.
// Imported by islands and component <script>s, so nothing here may import server code (the type import is erased).
// It is called where the action lives rather than from the shared layout: a script tag there would change every
// page's markup, and with it every byte-identity capture under test/.
import type { FeatureEvent } from './telemetry';

export function track(name: FeatureEvent, props?: Record<string, string>): void {
    try {
        // an automated browser (the evidence job's) is not a reader; Plausible's own script skips it too
        if (navigator.webdriver) return;
        (window as any).plausible?.(name, props ? { props } : undefined);
        const body = JSON.stringify({ type: 'feature', name, path: location.pathname, game_id: location.pathname.match(/\/game\/(\d+)/)?.[1] ?? null });
        navigator.sendBeacon('/api/client-log', new Blob([body], { type: 'application/json' }));
    } catch { /* counting an event never breaks the page */ }
}
