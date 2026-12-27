import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseForESLint } from 'astro-eslint-parser';
import { parser } from 'typescript-eslint';

// Advisory only. A positive direct gate dominates its right-hand side or
// consequent, never its alternate. Ignore callbacks and different viewers.
export function nestedChecks(filePath, code) {
    const options = { filePath, parser, sourceType: 'module', ecmaVersion: 'latest', loc: true, range: true };
    const { ast, visitorKeys } = filePath.endsWith('.astro') ? parseForESLint(code, options) : parser.parseForESLint(code, options);
    const matches = [];
    const gate = node => {
        if (node.type !== 'CallExpression' || node.callee.name !== 'isFeatureEnabled' ||
            node.arguments.length !== 2 || typeof node.arguments[0].value !== 'string') return null;
        const viewer = code.slice(...node.arguments[1].range);
        if (!/^(?:Astro\.)?locals$/.test(viewer)) return null;
        return viewer + '/' + node.arguments[0].value;
    };
    function visit(node, enabled) {
        if (!node) return;
        if (node.type.includes('Function')) enabled = [];
        const name = gate(node);
        if (name && enabled.includes(name)) matches.push(filePath + ':' + node.loc.start.line + ' ' + node.arguments[0].value);
        for (const key of visitorKeys[node.type] ?? []) {
            const check = node.type === 'LogicalExpression' && node.operator === '&&' && key === 'right' ? gate(node.left)
                : key === 'consequent' && node.test ? gate(node.test) : null;
            const child = node[key];
            if (Array.isArray(child)) child.forEach(c => visit(c, enabled));
            else visit(child, check ? [...enabled, check] : enabled);
        }
    }
    visit(ast, []);
    return matches;
}

export function redundantChecks() {
    const files = execFileSync('git', ['ls-files', '-z', 'src/*.astro', 'src/*.ts'], { encoding: 'utf8' });
    return files.split('\0').filter(Boolean).flatMap(path => {
        const code = readFileSync(path, 'utf8');
        if (code.split('isFeatureEnabled(').length < 3) return [];
        return nestedChecks(path, code);
    });
}
