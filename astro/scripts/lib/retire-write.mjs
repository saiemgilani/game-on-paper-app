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
    if (!target.startsWith(join(root, 'src') + sep) || realpathSync(target) !== target ||
        !lstatSync(target).isFile() || readFileSync(target, 'utf8') !== expected) {
        throw new Error('Unexpected link or changes at ' + path);
    }
    return target;
}

export function writeRetirement(directory, lock, edits, checkTree) {
    const root = realpathSync(directory);
    const files = [...edits].map(([path, edit], i) => {
        const target = checkedPath(root, path, edit.before);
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
    } catch (error) {
        // Do not overwrite intervening edits during rollback.
        for (const f of written.reverse()) {
            renameSync(f.original, checkedPath(root, f.path, f.edit.after));
        }
        rmSync(manifest);
        throw error;
    }
    rmSync(manifest);
}
