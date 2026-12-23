import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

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

export const workflowBash = gitBash() ?? 'bash';
