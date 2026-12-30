import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('refuse a hard-linked source without breaking its relationship to the original', () => {
    setup();
    linkSync(join(parent, files[0]), join(parent, 'alias'));
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, edits, () => {}))).toThrow('link');
    expect(readFileSync(join(parent, files[0]), 'utf8')).toBe('on');
});

test('a decoder replacement character cannot stand in for the original bytes', () => {
    setup();
    const path = join(parent, files[0]);
    writeFileSync(path, Buffer.from([255]));
    const lossy = new Map([[files[0], { before: readFileSync(path, 'utf8'), after: 'edited' }]]);
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, lossy, () => {}))).toThrow('changes');
    expect(readFileSync(path)).toEqual(Buffer.from([255]));
});

test('reject two paths for one target before calling the preflight', () => {
    setup();
    const twice = new Map(edits);
    twice.set('src/./state.ts', edits.get(files[1])!);
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, twice, () => {
        throw new Error('preflight ran');
    }))).toThrow('Duplicate');
});

test.each([false, true])('preserve a concurrent change at final check and restore independent files, policy error %s', fail => {
    setup();
    const original = readFileSync(new URL('../src/features/flags/registry.ts', import.meta.url), 'utf8');
    writeFileSync(join(parent, files[0]), original);
    const plan = new Map(edits);
    plan.set(files[0], { before: original, after: original + '\n' });
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, plan, (written?: string[]) => {
        if (!written) return;
        writeFileSync(join(parent, files[1]), 'later edit');
        if (fail) throw new Error('policy changed');
    }))).toThrow(/recovery/);
    expect(readFileSync(join(parent, files[0]), 'utf8')).toBe(original);
    expect(readFileSync(join(parent, files[1]), 'utf8')).toBe('later edit');
    expect(readFileSync(join(lock, '1.original'), 'utf8')).toBe('on');
    expect(JSON.parse(readFileSync(join(lock, 'recovery.json'), 'utf8'))).toEqual(files);
});

test.each(['original', 'next'])('stop before installing a changed staged %s', suffix => {
    setup();
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, edits,
        () => writeFileSync(join(lock, '1.' + suffix), 'modified')))).toThrow('changes at');
    for (const name of files) expect(readFileSync(join(parent, name), 'utf8')).toBe('on');
});

test('leave recovery instructions instead of installing a corrupt backup', () => {
    setup();
    expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, edits, (written?: string[]) => {
        if (!written) return;
        writeFileSync(join(lock, '0.original'), 'damaged');
        throw new Error('gate changed');
    }))).toThrow('Partial rollback');
    expect(JSON.parse(readFileSync(join(lock, 'recovery.json'), 'utf8'))).toEqual(files);
    expect(readFileSync(join(parent, files[0]), 'utf8')).toBe('retired');
    expect(readFileSync(join(parent, files[1]), 'utf8')).toBe('on');
});

test('capture the intended bytes before the preflight callback', () => {
    setup();
    const edit = { before: 'on', after: 'retired' };
    withRetirementLock(lock, () => writeRetirement(parent, lock, new Map([[files[0], edit]]), () => {
        edit.after = 'stale';
    }));
    expect(readFileSync(join(parent, files[0]), 'utf8')).toBe('retired');
});

test('reject empty and unchanged plans without touching source', () => {
    setup();
    for (const plan of [new Map(), new Map([[files[0], { before: 'on', after: 'on' }]])]) {
        expect(() => withRetirementLock(lock, () => writeRetirement(parent, lock, plan, () => {}))).toThrow();
    }
    expect(readFileSync(join(parent, files[0]), 'utf8')).toBe('on');
});
