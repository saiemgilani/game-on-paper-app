import { posix } from 'node:path';
import ts from 'typescript';

// The cycle check needs static edges. The importer report also follows lazy
// components. Types have no runtime effect in either view.
function isValueEdge(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return true; // side effects
    // TS 6 represents all clause-level import type forms with TypeKeyword.
    if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return false;
    if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) return true;
    const names = clause.namedBindings.elements;
    return !names.length || names.some(name => !name.isTypeOnly);
  }
  if (!ts.isExportDeclaration(node) || node.isTypeOnly) return false;
  const names = node.exportClause;
  return !names || !ts.isNamedExports(names) || !names.elements.length || names.elements.some(name => !name.isTypeOnly);
}

function scripts(file, source, imports) {
  if (!/\.(astro|svelte)$/.test(file)) return [source];
  const frontmatter = file.endsWith('.astro') && source.match(/^---\r?\n([\s\S]*?)^---\s*$/m);
  const rest = frontmatter ? source.slice(frontmatter[0].length) : source;
  const blocks = [];
  for (const [, attrs, body] of rest.matchAll(/<script\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/script\s*>)/gi)) {
    // Astro bundles a local src with no other attributes. Inline URLs are
    // resolved by the browser, not relative to the component on disk.
    const src = file.endsWith('.astro') && attrs.match(/^\s*src\s*=\s*(["'])(\.\.?\/[^"']+)\1\s*$/i);
    if (src) imports.add(src[2]);
    if (body) blocks.push(body);
  }
  if (frontmatter) blocks.unshift(frontmatter[1]);
  return blocks;
}

export function runtimeImports(file, source, { dynamic = false } = {}) {
  const imports = new Set();
  for (const code of scripts(file, source, imports)) {
    const kind = /\.[cm]?[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, kind);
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
  const candidates = [
    path, path.replace(/\.js$/, '') + '.ts', path + '.js', path + '.mjs',
    path + '/index.ts', path + '/index.js', path + '/index.mjs',
  ];
  return candidates.find(candidate => files.has(candidate));
}
