import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASTRO = fileURLToPath(new URL('../../', import.meta.url));

// Comparisons build both the current tree and older revisions from before the split.
export function flagFiles(astro = ASTRO) {
    const dir = join(astro, 'src/features/flags/states');
    if (existsSync(dir)) {
        return readdirSync(dir).filter(name => name.endsWith('.ts')).sort().map(name => join(dir, name));
    }
    const legacy = join(astro, 'src/utils/features.ts');
    return existsSync(legacy) ? [legacy] : [];
}

export function flagSource(astro = ASTRO) {
    return flagFiles(astro).map(path => readFileSync(path, 'utf8')).join('\n');
}
