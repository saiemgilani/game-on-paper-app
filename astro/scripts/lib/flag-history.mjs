import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { prsFromSubjects } from './flag-evidence-checks.mjs';

// Read the history once, including removals. A league id by itself is not a flag.
// Git -G restricts the patch stream to relevant files. The JS expression finds
// the individual flags when one change touched several in the same file.
const marker = /(?:isFeatureEnabled\(|flag: *)["'`]([a-z0-9-]+)["'`]|data-flag=["']([a-z0-9-]+)["']|^\s*["'`]([a-z0-9-]+)["'`]: *["'](?:on|off|preview)["']/g;

export async function flagHistory(astro, flags) {
    const result = new Map(flags.map(flag => [flag, new Set()]));
    if (!result.size) return result;
    const git = spawn('git', ['-C', astro, 'log', '--format=%x00%s', '--no-color', '--no-ext-diff', '-U0',
        '-GisFeatureEnabled\\(|flag:|data-flag=|: *["\'](on|off|preview)["\']', 'HEAD', '--', 'src',
        ':(exclude)src/utils/flagEvidence.ts', ':(exclude)src/features/flags/evidence/**'],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
    const closed = once(git, 'close');
    const lines = createInterface({ input: git.stdout, crlfDelay: Infinity });
    const [[code]] = await Promise.all([closed, scanChanges(lines, result)]);
    if (code !== 0) throw new Error('Unable to read feature history from git');
    return result;
}

export async function scanChanges(lines, result) {
    let pr;
    for await (const line of lines) {
        if (line.startsWith('\0')) {
            [pr] = prsFromSubjects([line.slice(1)]);
            continue;
        }
        if (!pr || (line[0] !== '+' && line[0] !== '-')) continue;
        for (const match of line.slice(1).matchAll(marker)) {
            result.get(match[1] ?? match[2] ?? match[3])?.add(pr);
        }
    }
}
