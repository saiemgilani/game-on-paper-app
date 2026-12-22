import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { resolveImport, runtimeImports } from './lib/source-imports.mjs';

const root = new URL('../src/', import.meta.url);
const [mode, target] = process.argv.slice(2);
const expanded = mode === '--all';
if (mode && !expanded && (mode !== '--why' || !target)) {
  console.error('Usage: node scripts/module-graph.mjs [--all | --why src/path/to/module.ts]');
  process.exit(2);
}

// Only static TypeScript edges can fail the cycle gate. For a specific file,
// also show importers in UI components and literal import() calls.
const explain = mode === '--why';
const extensions = (explain || expanded) ? /\.(ts|js|mjs|svelte|astro)$/ : /\.ts$/;
const files = readdirSync(root, { recursive: true })
  .map(path => path.replaceAll('\\', '/'))
  .filter(path => extensions.test(path) && !path.endsWith('.d.ts'))
  .sort();
const imports = new Map(files.map(file => [file, new Set()]));
const dependents = new Map(files.map(file => [file, new Set()]));

for (const [file, edges] of imports) {
  const source = readFileSync(new URL(file, root), 'utf8');
  for (const specifier of runtimeImports(file, source, { dynamic: explain || expanded })) {
    const dependency = resolveImport(file, specifier, imports);
    if (!dependency) continue;
    edges.add(dependency);
    dependents.get(dependency).add(file);
  }
}

if (explain) {
  const file = posix.normalize(target.replaceAll('\\', '/')).replace(/^src\//, '');
  const callers = dependents.get(file);
  if (!callers) {
    console.error('Unknown source file:', file);
    process.exit(2);
  }
  console.log(file, 'has', callers.size, 'direct runtime importers');
  for (const caller of callers) console.log(caller);
  process.exit(0);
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

console.log(files.length, expanded ? 'Runtime' : 'TypeScript', 'modules. Top modules by number of direct importers:');
for (const [file, count] of [...dependents].map(([file, callers]) => [file, callers.size]).sort((a, b) => b[1] - a[1]).slice(0, 10)) {
  console.log(count, file);
}
console.log(cycles.length, 'back edges');
if (!expanded && cycles.length) process.exitCode = 1;
for (const cycle of cycles) console.log(cycle.join(' -> '));
