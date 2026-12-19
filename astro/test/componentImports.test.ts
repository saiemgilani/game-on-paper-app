import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { resolveImport, runtimeImports } from '../scripts/lib/source-imports.mjs';

const root = fileURLToPath(new URL('../src/', import.meta.url));

test('each Astro and Svelte component in components or features has a production importer', () => {
    const files = new Set(readdirSync(root, { recursive: true, encoding: 'utf8' })
        .map(file => file.replaceAll('\\', '/')));
    const components = [...files].filter(file => /^(components|features)\/.*\.(astro|svelte)$/.test(file));
    const imports = new Set<string>();
    for (const file of files) {
        if (!/\.(astro|svelte|[cm]?[jt]sx?)$/.test(file)) continue;
        const source = readFileSync(join(root, file), 'utf8');
        if (!source.includes('.astro') && !source.includes('.svelte')) continue;
        for (const specifier of runtimeImports(file, source, { dynamic: true })) {
            // Loading a component as text or a URL does not render it.
            if (/[?&](raw|url)(?:[=&#]|$)/.test(specifier)) continue;
            const path = resolveImport(file, specifier, files);
            if (path) imports.add(path);
        }
    }
    expect(components.filter(file => !imports.has(file))).toEqual([]);
});
