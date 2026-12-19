import { posix } from 'node:path';
import ts from 'typescript';

// The cycle check needs static edges. The importer report also follows lazy
// components. Types have no runtime effect in either view.
function isValueEdge(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return true; // side effects
    if (clause.isTypeOnly) return false;
    if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) return true;
    const names = clause.namedBindings.elements;
    return !names.length || names.some(name => !name.isTypeOnly);
  }
  if (!ts.isExportDeclaration(node) || node.isTypeOnly) return false;
  const names = node.exportClause;
  return !names || !ts.isNamedExports(names) || !names.elements.length || names.elements.some(name => !name.isTypeOnly);
}

function scripts(file, source) {
  if (!/\.(astro|svelte)$/.test(file)) return [source];
  const frontmatter = file.endsWith('.astro') && source.match(/^---\r?\n([\s\S]*?)^---\s*$/m);
  const rest = frontmatter ? source.slice(frontmatter[0].length) : source;
  const blocks = Array.from(rest.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), match => match[1]);
  if (frontmatter) blocks.unshift(frontmatter[1]);
  return blocks;
}

export function runtimeImports(file, source, { dynamic = false } = {}) {
  const imports = new Set();
  for (const code of scripts(file, source)) {
    const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    for (const node of tree.statements) {
      if (isValueEdge(node) && node.moduleSpecifier) imports.add(node.moduleSpecifier.text);
    }
    if (!dynamic) continue;
    function visit(node) {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const target = node.arguments[0];
        if (target && ts.isStringLiteralLike(target)) imports.add(target.text);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  return imports;
}

// Keep repository-relative paths portable between Windows and Linux.
export function resolveImport(file, specifier, files) {
  if (!specifier.startsWith('.')) return;
  const path = posix.join(posix.dirname(file), specifier.split(/[?#]/, 1)[0]);
  return [path, path.replace(/\.js$/, '') + '.ts', path + '/index.ts'].find(p => files.has(p));
}
