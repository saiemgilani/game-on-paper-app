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
    if (!target.startsWith(join(root, 'src') + sep)) throw new Error('Unexpected source path ' + path);
    return checkedFile(target, expected);
}

// The staged files can change too. Never install a different replacement
// or roll back to a damaged backup even if the working file still matches.
function checkedFile(target, expected) {
    const stat = lstatSync(target);
    if (realpathSync(target) !== target || !stat.isFile() || stat.nlink !== 1 ||
        !readFileSync(target).equals(Buffer.from(expected, 'utf8'))) {
        throw new Error('Unexpected link or changes at ' + target);
    }
    return target;
}

export function writeRetirement(directory, lock, edits, checkTree) {
    const root = realpathSync(directory);
    const targets = new Set();
    const staging = realpathSync(lock);
    const files = [...edits].map(([path, { before, after }], i) => {
        if (typeof before !== 'string' || typeof after !== 'string' || before === after) {
            throw new Error('Invalid or unchanged replacement at ' + path);
        }
        const edit = { before, after };
        const target = checkedPath(root, path, edit.before);
        if (targets.has(target)) throw new Error('Duplicate target at ' + path);
        targets.add(target);
        const mode = lstatSync(target).mode;
        const original = join(staging, i + '.original');
        const next = join(staging, i + '.next');
        writeFileSync(original, edit.before, { flag: 'wx', mode });
        writeFileSync(next, edit.after, { flag: 'wx', mode });
        return { path, edit, original, next };
    });
    if (!files.length) throw new Error('Empty retirement plan');
    const manifest = join(staging, 'recovery.json');
    const written = [];
    checkTree();
    writeFileSync(manifest, JSON.stringify(files.map(f => f.path)), { flag: 'wx' });
    try {
        for (const f of files) {
            const target = checkedPath(root, f.path, f.edit.before);
            checkedFile(f.original, f.edit.before);
            renameSync(checkedFile(f.next, f.edit.after), target);
            written.push(f);
        }
        checkTree(written.map(f => f.path));
        for (const f of written) checkedPath(root, f.path, f.edit.after);
    } catch (error) {
        // Do not overwrite intervening edits during rollback.
        const blocked = [];
        for (const f of written.reverse()) {
            try {
                renameSync(checkedFile(f.original, f.edit.before), checkedPath(root, f.path, f.edit.after));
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
