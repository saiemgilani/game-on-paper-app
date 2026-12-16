// Static, relative, value imports and re-exports between src TypeScript files.
// This is a source graph, not a bundle graph. Components, dynamic imports,
// declarations and explicit type-only edges are outside its scope.
import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import ts from 'typescript';

const root = new URL('../src/', import.meta.url);
const files = readdirSync(root, { recursive: true })
  .map(path => path.replaceAll('\\', '/'))
  .filter(path => path.endsWith('.ts') && !path.endsWith('.d.ts'))
  .sort();
const imports = new Map(files.map(file => [file, new Set()]));
const dependents = new Map(files.map(file => [file, 0]));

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

for (const [file, edges] of imports) {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, root), 'utf8'), ts.ScriptTarget.Latest);
  for (const node of source.statements) {
    if (!isValueEdge(node)) continue;
    const spec = node.moduleSpecifier?.text;
    if (!spec?.startsWith('.')) continue;
    const path = posix.join(posix.dirname(file), spec);
    const target = [path, path.replace(/\.js$/, '') + '.ts', path + '/index.ts'].find(p => imports.has(p));
    if (target) edges.add(target);
  }
  for (const target of edges) dependents.set(target, dependents.get(target) + 1);
}

// A back edge into the current traversal gives a concrete cycle to break.
// One example path per back edge is enough to locate the offending import.
const seen = new Set();
const stack = [];
const cycles = [];
function visit(file) {
  const start = stack.indexOf(file);
  if (start >= 0) {
    cycles.push([...stack.slice(start), file]);
    return;
  }
  if (seen.has(file)) return;
  seen.add(file);
  stack.push(file);
  for (const target of imports.get(file)) visit(target);
  stack.pop();
}
for (const file of files) visit(file);

console.log(files.length, 'TypeScript modules. Top modules by number of direct importers:');
for (const [file, count] of [...dependents].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
  console.log(count, file);
}
console.log(cycles.length, 'back edges');
if (cycles.length) process.exitCode = 1;
for (const cycle of cycles) console.log(cycle.join(' -> '));
