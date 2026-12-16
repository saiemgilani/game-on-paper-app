// @vitest-environment jsdom
// One logo drawn without CORS taints a chart's canvas, and Chrome then disables the right-click "Copy image" on it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { chartTeamLogo } from '../src/resources/chart';

describe('chart logos load CORS-clean', () => {
    test('the request is CORS from the start: crossOrigin is set before src', () => {
        const set: string[] = [];
        class FakeImage {
            constructor(public width: number, public height: number) {}
            set crossOrigin(v: string) { set.push(`crossOrigin=${v}`); }
            set src(v: string) { set.push(`src=${v}`); }
        }
        const real = globalThis.Image;
        globalThis.Image = FakeImage as any;
        try {
            chartTeamLogo('nfl', 10, false, 30);
            chartTeamLogo('cfb', 59, true, 30);
            chartTeamLogo('cfb', '61', true, 30); // a special mark with no dark file of its own
        } finally { globalThis.Image = real; }
        expect(set).toEqual([
            'crossOrigin=anonymous', 'src=https://a.espncdn.com/i/teamlogos/nfl/500/ten.png',
            'crossOrigin=anonymous', 'src=/assets/img/gt-old-gold-dark.png',
            'crossOrigin=anonymous', 'src=/assets/img/ennui-uga.png',
        ]);
    });

    test('every image a chart component makes itself is CORS too', () => {
        const dirs = ['charts', 'game/drives'].map((d) => join(__dirname, '../src/components', d));
        const files = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.svelte')).map((f) => join(d, f)));
        const made = files.map((f) => [f, readFileSync(f, 'utf8')] as const).filter(([, s]) => s.includes('new Image('));
        expect(made.length).toBeGreaterThan(0);
        for (const [f, s] of made) {
            const images = [...s.matchAll(/(\w+)\s*=\s*new Image\(/g)];
            expect(images.length, `${f}: name every image`).toBe(s.match(/new Image\(/g)!.length);
            // between making an image and giving it a src, that same image goes CORS
            for (const m of images) {
                const before = s.slice(m.index).split(`${m[1]}.src`)[0];
                expect(before, `${f}: ${m[1]}`).toMatch(new RegExp(`${m[1]}\\.(crossOrigin = |setAttribute\\('crossOrigin',\\s*)'anonymous'`));
            }
        }
    });
});
