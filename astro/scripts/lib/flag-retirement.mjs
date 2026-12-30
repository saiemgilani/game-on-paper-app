import ts from 'typescript';
import { retireAstro } from './retire-astro.mjs';

function unescapeSource(text) {
    return text.replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]+)\}|(\r\n?|\n|\u2028|\u2029)|(.))/g,
        (raw, hex, unit, point, continuation, character) => {
            if (continuation) return '';
            if (character) return character;
            const value = parseInt(hex ?? unit ?? point, 16);
            return value <= 0x10ffff ? String.fromCodePoint(value) : raw;
        });
}

// The audit counts literal strings even in comments. Ignore TS documentation
// examples only when parsing confirms there are no matching executable strings.
function isReference(path, text, name) {
    // Astro and Svelte can contain the same escaped JS literals as TypeScript.
    // Decode only for a conservative match, never for the source rewrite.
    if (!text.includes(name) && (!text.includes('\\') || !unescapeSource(text).includes(name))) return false;
    if (!path.endsWith('.ts')) return true;
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
    if (file.parseDiagnostics.length) return true;
    function matches(node) {
        if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && node.text.includes(name)) return true;
        if (ts.isTemplateExpression(node) && node.getText(file).includes(name)) return true;
        return ts.forEachChild(node, matches);
    }
    return !!matches(file);
}

export function assessRetirement(row, sources, shallow) {
    const blockers = [...row.errors];
    if (row.state !== 'on') blockers.push('not public');
    if (row.kind !== 'release') blockers.push(row.kind);
    if (row.resolverGate) blockers.push('entitlement gate');

    let component = null;
    let consumers = [];
    if (!blockers.length) {
        consumers = [...sources].filter(([path, text]) => isReference(path, text, row.name)).map(([path]) => path);
        // Keep every conservative match for safety. Put direct checks ahead
        // of incidental text so common terms such as "coaches" stay useful.
        const direct = [...consumers].filter(path => {
            const body = sources.get(path);
            return body.includes("isFeatureEnabled('" + row.name + "'") ||
                body.includes('isFeatureEnabled("' + row.name + '"');
        });
        const priority = new Set(direct);
        consumers = [...direct, ...consumers.filter(path => !priority.has(path))];
        if (consumers.length !== 1 || !consumers[0].endsWith('.astro')) {
            blockers.push('expected a single Astro consumer');
        } else {
            try {
                retireAstro(consumers[0], sources.get(consumers[0]), row.name);
                component = consumers[0];
            } catch (error) {
                blockers.push('manual review: ' + error.message.split('\n')[0].slice(0, 100));
            }
        }
    }
    if (shallow || !Number.isFinite(row.ageDays) || row.ageDays < 0) blockers.push('incomplete history');
    return { component, consumers, blockers, eligible: !blockers.length && row.ageDays >= 30 };
}

function removeState(text, name) {
    const lines = text.split(/(?<=\n)/);
    const exact = lines.map((line, i) => line.trim() === `'${name}': 'on',` ? i : -1).filter(i => i >= 0);
    if (exact.length !== 1) throw new Error(name + ': expected one standalone public declaration');
    const end = exact[0];
    let start = end;
    // The registry uses adjacent // paragraphs for flag descriptions. Never
    // consume separators, standalone headings, directives or previous blocks.
    while (start && /^\s*\/\/\s+(?![-=*@#]|\s*$)\S/.test(lines[start - 1])) start--;
    lines.splice(start, end - start + 1);
    return lines.join('');
}

function removePolicy(text, name) {
    const token = "'" + name + "',";
    const start = text.indexOf(token);
    if (start < 0 || start !== text.lastIndexOf(token) ||
        !text.slice(0, start).match(/const releases:[^\[]*\[[^\]]*$/)) {
        throw new Error(name + ': expected one release classification');
    }
    // Keep unrelated lines byte-for-byte intact. At the end of a line the
    // separator belongs to the removed name instead of its successor.
    const suffix = text.slice(start + token.length);
    if (/^[ \t]*\r?\n/.test(suffix)) return text.slice(0, start).replace(/[ \t]+$/, '') + suffix.replace(/^[ \t]*/, '');
    return text.slice(0, start) + suffix.replace(/^ /, '');
}

// Build every edit in memory, including repeated edits to one owner file.
// Callers always work from fresh audit results, never a submitted report.
export function retirementPlan({ rows, unknown, shallow }, names, read, { dryRun = false } = {}) {
    if (!names.length || names.some(name => !/^[a-z0-9][a-z0-9-]*$/.test(name))) {
        throw new Error('Supply explicit flag names and optionally --dry-run or --apply');
    }
    if ((!dryRun && shallow) || unknown.length || rows.some(r => r.errors.length)) throw new Error('Fix audit errors or fetch full history first');
    const edits = new Map();
    function edit(path, transform) {
        const before = edits.get(path)?.before ?? read(path);
        edits.set(path, { before, after: transform(edits.get(path)?.after ?? before) });
    }
    for (const name of new Set(names)) {
        const candidates = rows.filter(r => r.name === name);
        if (candidates.length > 1) throw new Error(name + ': duplicate retirement rows');
        const [row] = candidates;
        const blockers = row?.blockers.filter(reason => !dryRun || reason !== 'incomplete history');
        if (!row?.component || blockers.length) throw new Error(name + ': ' + (blockers?.join(', ') || 'unknown flag'));
        // A stale blocker list alone cannot authorize a different caller,
        // a changed classification or a resolver-protected feature.
        if ((!dryRun && (!Number.isFinite(row.ageDays) || row.ageDays < 0)) ||
            row.state !== 'on' || row.kind !== 'release' || row.resolverGate ||
            row.consumers?.length !== 1 || row.consumers[0] !== row.component) {
            throw new Error(name + ': inconsistent retirement audit');
        }
        edit(row.component, text => retireAstro(row.component, text, name));
        edit('src/features/flags/states/' + row.owner + '.ts', text => removeState(text, name));
        edit('src/features/flags/lifecycle.ts', text => removePolicy(text, name));
    }
    return edits;
}
