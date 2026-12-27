// Turns preview flags on in the registry, for a promotion pull request (.github/workflows/flag-promote.yml; the admin
// Flags tab starts it, src/utils/flagPromotion.ts). For each flag it changes the one line `'<flag>': 'preview'` to 'on'
// in features/flags/states/ and takes its entry out of features/flags/evidence/, as features/flags/README.md asks.
// It changes nothing at all unless every flag matches exactly once in both.
//
//   node scripts/promote-flags.mjs <flag> [<flag> ...]      (from astro/)
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { flagFiles } from './lib/flag-sources.mjs';

const ASTRO = fileURLToPath(new URL('../', import.meta.url));

const stateLine = (flag) => new RegExp(String.raw`^(\s*'${flag}': )'preview'(?=,)`, 'gm');

/** Where `flag`'s entry sits in an evidence file: its own comment lines, the entry and its comma. Null when it has none. */
function entryRange(source, flag) {
    if (!new RegExp(`'${flag}'\\s*:\\s*\\{`).test(source)) return null; // most files: not worth a parse
    const file = ts.createSourceFile('evidence.ts', source, ts.ScriptTarget.Latest, true);
    const found = [];
    for (const statement of file.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const { initializer } of statement.declarationList.declarations) {
            let value = initializer;
            while (value && (ts.isSatisfiesExpression(value) || ts.isAsExpression(value))) value = value.expression;
            if (!value || !ts.isObjectLiteralExpression(value)) continue;
            for (const p of value.properties) {
                // a flag's state line is a property of the same name, with a string: an evidence entry is an object
                if (ts.isPropertyAssignment(p) && ts.isStringLiteral(p.name) && p.name.text === flag && ts.isObjectLiteralExpression(p.initializer)) found.push(p);
            }
        }
    }
    if (found.length > 1) throw new Error(`${flag} has ${found.length} evidence entries`);
    if (!found.length) return null;
    let start = source.lastIndexOf('\n', found[0].getStart(file)) + 1;
    // the comment right above belongs to the entry; a section heading (`// ---- team pages ----`) does not
    for (;;) {
        const above = source.lastIndexOf('\n', start - 2) + 1;
        if (start < 2 || !/^\s*\/\/(?! ----)/.test(source.slice(above, start))) break;
        start = above;
    }
    const comma = source.indexOf('\n', found[0].getEnd());
    return [start, comma + 1];
}

/** `files` (path -> text) with every flag promoted. Throws, naming the flag, when one does not match exactly once. */
export function promote(files, flags) {
    const out = new Map(files);
    for (const flag of new Set(flags)) {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(flag)) throw new Error(`not a flag name: ${flag}`);
        const states = [...out].flatMap(([path, text]) => (text.match(stateLine(flag)) ?? []).map(() => path));
        if (states.length !== 1) throw new Error(`${flag}: expected one 'preview' line in the registry, found ${states.length}`);
        const entries = [...out].flatMap(([path, text]) => { const range = entryRange(text, flag); return range ? [{ path, range }] : []; });
        if (entries.length !== 1) throw new Error(`${flag}: expected one evidence entry, found ${entries.length}`);
        const [{ path, range }] = entries;
        const text = out.get(path);
        out.set(path, text.slice(0, range[0]) + text.slice(range[1]));
        out.set(states[0], out.get(states[0]).replace(stateLine(flag), "$1'on'"));
    }
    return out;
}

/** The registry's state and evidence files as they are on disk. */
export function flagSources(astro = ASTRO) {
    const evidence = join(astro, 'src/features/flags/evidence');
    const paths = [...flagFiles(astro), ...readdirSync(evidence).filter((f) => f.endsWith('.ts')).sort().map((f) => join(evidence, f))];
    return new Map(paths.map((p) => [p, readFileSync(p, 'utf8')]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const flags = process.argv.slice(2);
    if (!flags.length) { console.error('name at least one flag'); process.exit(1); }
    try {
        const before = flagSources();
        const after = promote(before, flags);
        for (const [path, text] of after) if (text !== before.get(path)) { writeFileSync(path, text); console.log(`changed ${path.slice(ASTRO.length)}`); }
    } catch (err) {
        console.error(`nothing was changed: ${err.message}`);
        process.exit(1);
    }
}
