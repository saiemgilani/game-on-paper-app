import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { resolveImport, runtimeImports } from '../scripts/lib/source-imports.mjs';

test('only static runtime imports and re-exports affect cycle detection', () => {
    const source = `
        import './register';
        import { type Row } from './types';
        import type Header from './header';
        import type * as Model from './model';
        import type { Shared } from './shared';
        export type { Result } from './result';
        export { type Input, parse } from './parser';
        export * from './values';
        const load = () => import('./lazy');
    `;
    expect([...runtimeImports('route.ts', source)]).toEqual(['./register', './parser', './values']);
    expect([...runtimeImports('route.ts', source, { dynamic: true })]).toContain('./lazy');
});

test('the chart route imports its layout once, while SEO imports only its type', () => {
    const imports = (file: string) => {
        const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
        return [...runtimeImports(file, source)].filter(path => path.endsWith('GenericPage.astro'));
    };
    expect(imports('components/routes/ChartBuilderRoute.astro')).toEqual(['../../layouts/GenericPage.astro']);
    expect(imports('utils/seo.ts')).toEqual([]);
});

test('component scripts count, template text and computed paths do not', () => {
    const source = `
        <script lang="ts">
            import Header from './Header.svelte';
            const load = () => import(name);
        </script>
        <p>import './unused'</p>
    `;
    expect([...runtimeImports('page.svelte', source, { dynamic: true })]).toEqual(['./Header.svelte']);
});

test('Astro bundled scripts count, external and inline URLs do not', () => {
    const source = `
        <script src="./main.js"></script>
        <script src='./lazy.mjs' />
        <script src="https://example.com/script.js"></script>
        <script is:inline src="./served.js" />
        <script data-src="./skip.js">import './local';</script>
    `;
    expect([...runtimeImports('page.astro', source)]).toEqual(['./main.js', './lazy.mjs', './local']);
});

test('extensionless paths can point to JavaScript modules and directory indexes', () => {
    const files = new Set(['utils/gopInbox.mjs', 'utils/imageFallback.inline.js', 'utils/lib/index.mjs']);
    const resolve = (path: string) => resolveImport('pages/page.astro', path, files);
    expect(resolve('../utils/gopInbox')).toBe('utils/gopInbox.mjs');
    expect(resolve('../utils/imageFallback.inline')).toBe('utils/imageFallback.inline.js');
    expect(resolve('../utils/lib')).toBe('utils/lib/index.mjs');
});

test('relative imports resolve file, index, emitted JS and query paths', () => {
    const files = new Set(['utils/parse.ts', 'types/index.ts', 'components/Header.astro']);
    const resolve = (path: string) => resolveImport('pages/page.ts', path, files);
    expect(resolve('../utils/parse')).toBe('utils/parse.ts');
    expect(resolve('../utils/parse.js')).toBe('utils/parse.ts');
    expect(resolve('../types')).toBe('types/index.ts');
    expect(resolve('../components/Header.astro?raw')).toBe('components/Header.astro');
    expect(resolve('external')).toBeUndefined();
});

test('TSX callers preserve lazy imports after JSX and erase type-only re-exports', () => {
    const source = `
        export { type PanelProps } from './Panel.svelte';
        const badge = <span>Details</span>;
        const load = () => import('./Panel.svelte');
    `;
    expect([...runtimeImports('view.tsx', source)]).toEqual([]);
    expect([...runtimeImports('view.tsx', source, { dynamic: true })]).toEqual(['./Panel.svelte']);
});
