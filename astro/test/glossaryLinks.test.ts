import { expect, test, vi } from 'vitest';
import football from '../src/static/glossary.json';
import basketball from '../src/static/glossary-basketball.json';
import { checkCitation, glossaryLinks } from '../scripts/lib/glossary-links.mjs';

test('validate heading, definition and league-note links including held terms', () => {
    const entries = [...Object.values(football).flat(), ...Object.values(basketball).flat()];
    const links = glossaryLinks(entries);
    expect(links.get('https://www.espn.com/college-football/qbr')).toContain('Expected QBR (xQBR)');
    expect([...links.keys()].some(url => url.includes('footballstudyhall.com'))).toBe(false);
    for (const href of ['', ' ', '//example.com', 'javascript:void(0)']) {
        expect(() => glossaryLinks([{ term: 'QBR', definition: `<a href='${href}'>QBR</a>` }])).toThrow('QBR');
    }
});

test('only persistent missing targets fail the scheduled check', async () => {
    const get = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(new Response());
    expect(await checkCitation('https://example.com', get)).toBe('ok');
    for (const status of [403, 404, 410, 429, 503]) {
        const request = async () => new Response(null, { status });
        expect(await checkCitation('https://example.com', request)).toBe(([404, 410].includes(status) ? 'broken' : 'unconfirmed') + ' HTTP ' + status);
    }
});
