import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { largestSwing } from '../src/utils/largestSwing';
import { loadGzJson } from './helpers/tables';

const drives = (fixture: string): any[][] => {
    const by = new Map<string, any[]>();
    for (const p of loadGzJson(fixture).plays) by.set(String(p['drive.id']), [...(by.get(String(p['drive.id'])) ?? []), p]);
    return [...by.values()];
};

test('an interception outranks the four-yard run before it (CLE at JAX 2026)', () => {
    const drive = drives('usage-nfl-401872922.json.gz').find((d) => d[0]['drive.id'] == 4018729221)!;
    for (const value of [(p: any) => p.wpa, (p: any) => p.EPA]) {
        const play = largestSwing(drive, value);
        expect(play.text).toMatch(/intended for J\.Jeudy INTERCEPTED/);
        expect(value(play)).toBeLessThan(0);
    }
});

test.each([['usage-cfb-400869270.json.gz', 26], ['usage-nfl-401872922.json.gz', 18]])('no play of a drive swings further: %s', (fixture, count) => {
    const all = drives(fixture);
    expect(all).toHaveLength(count);
    for (const key of ['wpa', 'EPA']) for (const d of all) {
        expect(Math.abs(largestSwing(d, (p) => p[key])[key] ?? 0)).toBe(Math.max(...d.map((p) => Math.abs(p[key] ?? 0))));
    }
});

test('a play without a number ranks last, and the first of a tie stays', () => {
    const plays = [{ id: 1, wpa: null }, { id: 2, wpa: 0 }, { id: 3, wpa: -0.1 }, { id: 4, wpa: 0.1 }];
    const pick = (n: number) => largestSwing(plays.slice(0, n), (p) => p.wpa).id;
    expect([pick(1), pick(2), pick(3), pick(4)]).toEqual([1, 2, 3, 3]);
});

test('both lines of the drive row use it, and the Best column stays the largest gain', () => {
    const row = readFileSync(new URL('../src/components/game/drives/DriveRow.astro', import.meta.url), 'utf8');
    expect(row).toContain('const maxWPA = largestSwing(drivePlays, (p) => p.wpa)');
    expect(row).toContain('const maxEPA = largestSwing(drivePlays, (p) => p.EPA)');
    expect(row).toContain('{Number.isFinite(bestEPA.EPA) ? roundNumber(bestEPA.EPA, 2, 2) : "-"}');
});
