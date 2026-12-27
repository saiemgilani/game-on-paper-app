import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { afterEach, expect, test } from 'vitest';
import { withRetirementLock, writeRetirement } from '../scripts/lib/retire-write.mjs';

const parent = mkdtempSync(join(tmpdir(), 'gop-flags-'));
const lock = join(parent, 'retirement.lock');
const files = ['src/gate.astro', 'src/state.ts'];
const edits = new Map(files.map(name => [name, { before: 'on', after: 'retired' }]));

function setup() {
    mkdirSync(join(parent, 'src'), { recursive: true });
    for (const name of files) writeFileSync(join(parent, name), 'on');
}

afterEach(() => rmSync(parent, { recursive: true, force: true }));

test('serialize writers and replace only the intended paths', () => {
    setup();
    withRetirementLock(lock, () => {
        expect(() => withRetirementLock(lock, () => {})).toThrow();
        writeRetirement(parent, lock, edits, () => {});
    });
    for (const name of files) expect(readFileSync(join(parent, name), 'utf8')).toBe('retired');
});

test('restore originals after a later replacement fails without touching a concurrent edit', () => {
    setup();
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, edits,
        () => writeFileSync(join(parent, files[1]), 'modified')))).toThrow('changes at');
    expect(readFileSync(join(parent, files[0]), 'utf8')).toBe('on');
    expect(readFileSync(join(parent, files[1]), 'utf8')).toBe('modified');
});

test('revalidate access inputs and roll back when a policy changes during apply', () => {
    setup();
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, edits,
        (written?: string[]) => { if (written) throw new Error('gate changed'); }))).toThrow('gate changed');
    for (const name of files) expect(readFileSync(join(parent, name), 'utf8')).toBe('on');
});

test('refuse a linked directory even if the file contents match', () => {
    setup();
    const outside = join(parent, 'other');
    mkdirSync(outside);
    writeFileSync(join(outside, 'gate.astro'), 'on');
    symlinkSync(outside, join(parent, 'src', 'linked'), 'junction');
    const linked = new Map([['src/linked/gate.astro', { before: 'on', after: 'retired' }]]);
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, linked, () => {}))).toThrow('link');
    expect(readFileSync(join(outside, 'gate.astro'), 'utf8')).toBe('on');
});
