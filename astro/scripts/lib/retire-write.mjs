import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

// The lock lives in this worktree's git directory. A hard interruption
// deliberately leaves its recovery manifest and originals for inspection.
export function withRetirementLock(lock, run) {
    mkdirSync(lock);
    try {
        return run();
    } finally {
        if (!recoveryNeeded(lock)) rmSync(lock, { recursive: true });
    }
}

function recoveryNeeded(lock) {
    return !!lstatSync(join(lock, 'recovery.json'), { throwIfNoEntry: false });
}

function checkedPath(root, path, expected) {
    const target = resolve(root, path);
    const stat = lstatSync(target);
    if (!target.startsWith(join(root, 'src') + sep) || realpathSync(target) !== target ||
        !stat.isFile() || stat.nlink !== 1 || !readFileSync(target).equals(Buffer.from(expected, 'utf8'))) {
        throw new Error('Unexpected link or changes at ' + path);
    }
    return target;
}

export function writeRetirement(directory, lock, edits, checkTree) {
    const root = realpathSync(directory);
    const targets = new Set();
    const files = [...edits].map(([path, edit], i) => {
        const target = checkedPath(root, path, edit.before);
        if (targets.has(target)) throw new Error('Duplicate target at ' + path);
        targets.add(target);
        const mode = lstatSync(target).mode;
        const original = join(lock, i + '.original');
        const next = join(lock, i + '.next');
        writeFileSync(original, edit.before, { flag: 'wx', mode });
        writeFileSync(next, edit.after, { flag: 'wx', mode });
        return { path, edit, original, next };
    });
    const manifest = join(lock, 'recovery.json');
    const written = [];
    checkTree();
    writeFileSync(manifest, JSON.stringify(files.map(f => f.path)), { flag: 'wx' });
    try {
        for (const f of files) {
            const target = checkedPath(root, f.path, f.edit.before);
            renameSync(f.next, target);
            written.push(f);
        }
        checkTree(written.map(f => f.path));
        for (const f of written) checkedPath(root, f.path, f.edit.after);
    } catch (error) {
        // Do not overwrite intervening edits during rollback.
        const blocked = [];
        for (const f of written.reverse()) {
            try {
                renameSync(f.original, checkedPath(root, f.path, f.edit.after));
            } catch (rollbackError) {
                blocked.push(rollbackError);
            }
        }
        if (blocked.length) {
            throw new AggregateError([error, ...blocked], 'Partial rollback. Inspect recovery files at ' + lock, { cause: error });
        }
        rmSync(manifest);
        throw error;
    }
    rmSync(manifest);
}
