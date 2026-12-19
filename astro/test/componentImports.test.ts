import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../src/', import.meta.url));

function runtimeImports(file: string): string[] {
    const source = readFileSync(join(root, file), 'utf8');
    if (!source.includes('.astro') && !source.includes('.svelte')) return [];

    // Parse only scripts and Astro frontmatter. Template markup can hide
    // imports from a TypeScript parser or look like code in its own right.
    if (!/\.(astro|svelte)$/.test(file)) return scriptImports(source, file);
    const frontmatter = source.match(/^---\r?\n([\s\S]*?)^---\s*$/m)?.[1] ?? '';
    const scripts = Array.from(source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1]);
    return scriptImports([frontmatter, ...scripts].join('\n'), file);
}

function scriptImports(source: string, file: string): string[] {
    const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, kind);
    const imports: string[] = [];

    function visit(node: ts.Node): void {
        if (ts.isImportDeclaration(node)) {
            const clause = node.importClause;
            if (clause?.isTypeOnly) return;
            const bindings = clause?.namedBindings;
            if (!clause?.name && bindings && ts.isNamedImports(bindings) &&
                bindings.elements.every(item => item.isTypeOnly)) return;
            if (ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
            if (node.exportClause && ts.isNamedExports(node.exportClause) &&
                node.exportClause.elements.every(item => item.isTypeOnly)) return;
            if (ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
        } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const target = node.arguments[0];
            if (target && ts.isStringLiteralLike(target)) imports.push(target.text);
        } else {
            ts.forEachChild(node, visit);
        }
    }
    visit(tree);
    return imports;
}

test('type-only imports do not keep a component alive', () => {
    // The layout and breadcrumb imports used by ChartBuilderRoute.
    const imports = scriptImports(`
        import GenericPage from '../../layouts/GenericPage.astro';
        import type { PageBreadcrumb } from '../../layouts/GenericPage.astro';
    `, 'ChartBuilderRoute.astro');
    expect(imports).toEqual(['../../layouts/GenericPage.astro']);
});

test('each Astro and Svelte component in components or features has a production importer', () => {
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' });
    // Pages and Markdown layouts are framework entry points. Tests and docs
    // alone should never keep a retired component in these folders.
    const components = files.filter(file =>
        (file.startsWith('components' + sep) || file.startsWith('features' + sep)) && /\.(astro|svelte)$/.test(file)
    );
    const imports = new Set<string>();
    for (const file of files) {
        if (!/\.(astro|svelte|[cm]?[jt]sx?)$/.test(file)) continue;
        for (const fileName of runtimeImports(file)) {
            if (fileName.startsWith('.')) imports.add(join(dirname(file), fileName));
        }
    }
    expect(components.filter(file => !imports.has(file))).toEqual([]);
});
