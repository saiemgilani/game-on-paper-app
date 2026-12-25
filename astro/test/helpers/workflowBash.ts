import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

// Git for Windows ships the shell and tools under usr/bin. Calling Bash directly
// avoids the bin wrapper and the WSL launcher, which handles Windows paths and
// the quoted -c script differently. Other installations keep the PATH lookup.
function gitBash(): string | undefined {
    if (process.platform !== 'win32') return;
    for (const dir of (process.env.PATH ?? process.env.Path)?.split(delimiter) ?? []) {
        if (!dir || !existsSync(join(dir, 'git.exe'))) continue;
        const bash = join(dir, '..', 'usr', 'bin', 'bash.exe');
        if (existsSync(bash)) return bash;
    }
}

const bundled = gitBash();
export const workflowBash = bundled ?? 'bash';

// Direct bash.exe skips the bin wrapper that normally puts tr, sed and
// other Git utilities on PATH. Scope this to the workflow subprocess.
export function workflowEnv() {
    if (!bundled) return process.env;
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === 'path') delete env[key];
    }
    env.PATH = [dirname(bundled), process.env.PATH ?? process.env.Path].filter(Boolean).join(delimiter);
    return env;
}
