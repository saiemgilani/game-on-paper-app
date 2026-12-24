import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { inspect } from '../scripts/lib/install-shell.mjs';

const body = (name: string) => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const offline = body('offline.html');
const response = { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' }, text: offline };

test('shell files require the correct content and MIME type, allowing checkout line endings', () => {
    expect(inspect('/offline', response, offline.replaceAll('\r\n', '\n')).state).toBe('match');
    expect(inspect('/offline', { ...response, text: offline + '<script></script>' }, offline).state).toBe('mismatch');
    for (const [file, mime] of [['app.webmanifest', 'application/manifest+json'], ['sw.js', 'text/javascript']]) {
        const text = body(file);
        expect(inspect('/' + file, { ...response, text }, text).state).toBe('wrong-type');
        expect(inspect('/' + file, { ...response, text, headers: { 'content-type': mime } }, text).state).toBe('match');
    }
});

test('challenge, access denial, missing file and unrelated HTML are distinct failures', () => {
    // The anonymous browser probe received this title on /offline. The diagnostic never emits the HTML.
    const challenge = { ...response, status: 403, text: '<title>Just a moment...</title>' };
    expect(inspect('/offline', challenge, offline).state).toBe('challenge');
    expect(inspect('/offline', { ...response, headers: { 'cf-mitigated': 'challenge' } }, offline).state).toBe('challenge');
    expect(inspect('/offline', { ...response, status: 403 }, offline).state).toBe('unavailable');
    expect(inspect('/offline', { ...response, status: 404 }, offline).state).toBe('missing');
    expect(inspect('/nfl/charts/league', response).state).toBe('missing-root');
    expect(inspect('/charts/trends', response).state).toBe('missing-root');
});
