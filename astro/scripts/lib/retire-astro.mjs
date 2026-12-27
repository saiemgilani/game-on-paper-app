import { posix } from 'node:path';
import { parseForESLint } from 'astro-eslint-parser';
import { parser } from 'typescript-eslint';

function parse(filePath, text) {
    return parseForESLint(text, { filePath, parser, sourceType: 'module', ecmaVersion: 'latest',
        eslintScopeManager: true, range: true, comment: true });
}

function requireShape(ok, reason) {
    if (!ok) throw new Error(reason);
}

// Only one direct, imported gate per flag. Other uses require a human who can
// check data loading, entitlement, cache keys and dynamically assembled names.
export function retireAstro(file, text, flag) {
    const { ast, scopeManager, visitorKeys } = parse(file, text);
    const parents = new Map();
    const literals = [];
    function visit(node, parent) {
        if (!node) return;
        parents.set(node, parent);
        if (node.type === 'Literal' && node.value === flag) literals.push(node);
        for (const key of visitorKeys[node.type] ?? []) {
            const child = node[key];
            if (Array.isArray(child)) child.forEach(c => visit(c, node));
            else visit(child, node);
        }
    }
    visit(ast);
    requireShape(literals.length === 1, 'expected one literal');
    requireShape(text.split(flag).length === 2, 'review additional references');
    const call = parents.get(literals[0]);
    const scope = scopeManager.scopes.find(s => s.type === 'module');
    const gate = scope?.set.get('isFeatureEnabled');
    requireShape(!scopeManager.scopes.some(s => s.set.get('Astro')?.defs.length), 'shadowed Astro binding');
    const def = gate?.defs[0];
    requireShape(call.type === 'CallExpression' && !call.optional &&
        call.arguments.length === 2 && call.arguments[0] === literals[0] &&
        text.slice(...call.arguments[1].range) === 'Astro.locals' &&
        def?.node.type === 'ImportSpecifier' && def.node.imported.name === 'isFeatureEnabled' &&
        def.parent.source.value.startsWith('.') &&
        posix.join(posix.dirname(file), def.parent.source.value) === 'src/utils/features' &&
        gate.references.some(r => r.identifier === call.callee), 'expected a direct feature check');
    const edits = [];
    function replace(node, value) {
        const [start, end] = node.range;
        requireShape(!ast.comments.some(c => c.range[0] >= start && c.range[1] <= end), 'check embedded comments');
        edits.push({ start, end, value });
    }
    const parent = parents.get(call);
    const container = parents.get(parent);
    if (parent.type === 'LogicalExpression' && parent.operator === '&&' && parent.left === call) {
        if (container.type === 'JSXExpressionContainer' && parent.right.type === 'JSXElement' &&
            parents.get(container).children?.includes(container)) {
            replace(container, text.slice(...parent.right.range));
        } else {
            // Keep the other guard and all its parentheses, e.g. bothSides before a schedule read.
            requireShape(parent.right.type === 'Identifier' && container.type === 'ConditionalExpression' &&
                container.test === parent, 'unsupported conditional');
            replace(parent, parent.right.name);
        }
    } else {
        requireShape(parent.type === 'VariableDeclarator' && parent.init === call && parent.id.type === 'Identifier' &&
            container.kind === 'const' && container.declarations.length === 1 && parents.get(container) === ast,
            'unsupported gate expression');
        const reads = scope.set.get(parent.id.name).references.filter(r => r.isRead());
        requireShape(reads.length > 0, 'unused variable');
        for (const { identifier } of reads) {
            const expr = parents.get(identifier);
            const attr = parents.get(expr);
            requireShape(expr.type === 'JSXExpressionContainer' && expr.expression === identifier &&
                attr.type === 'JSXAttribute' && attr.value === expr, 'expected only direct component props');
            replace(expr, '{true}');
        }
        replace(container, '');
    }
    if (gate.references.length === 1) {
        requireShape(def.parent.specifiers.length === 1, 'review shared import');
        replace(def.parent, '');
    }
    let out = text;
    for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
        out = out.slice(0, start) + value + out.slice(end);
    }
    parse(file, out);
    return out;
}
