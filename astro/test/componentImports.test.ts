import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preProcessFile } from 'typescript';
import { expect, test } from 'vitest';

test('each Astro and Svelte component in components or features has a production importer', () => {
    const root = fileURLToPath(new URL('../src/', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' });
    // Pages and Markdown layouts are framework entry points. Tests and docs
    // alone should never keep a retired component in these folders.
    const components = files.filter(file =>
        (file.startsWith('components' + sep) || file.startsWith('features' + sep)) && /\.(astro|svelte)$/.test(file)
    );
    const imports = new Set<string>();
    for (const file of files) {
        if (!/\.(astro|svelte|[cm]?[jt]sx?)$/.test(file)) continue;
        const source = readFileSync(join(root, file), 'utf8');
        if (!source.includes('.astro') && !source.includes('.svelte')) continue;
        for (const { fileName } of preProcessFile(source).importedFiles) {
            if (fileName.startsWith('.')) imports.add(join(dirname(file), fileName));
        }
    }
    expect(components.filter(file => !imports.has(file))).toEqual([]);
});
