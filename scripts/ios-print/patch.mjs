// Run from astro/. The build a preview viewer gets: every 'preview' flag on, gop-plus apart (it moves pages behind
// /pricing), as scripts/lighthouse-compare.mjs does; and the Data API read from the local captures.
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { flagFiles } = await import(pathToFileURL(join(process.cwd(), 'scripts/lib/flag-sources.mjs')));
for (const f of flagFiles(process.cwd())) writeFileSync(f, readFileSync(f, 'utf8').replace(/(['"])([\w-]+)\1(\s*:\s*)(['"])preview\4/g, (m, q, k, c) => k === 'gop-plus' ? m : `${q}${k}${q}${c}'on'`));
for (const p of execSync("grep -rl 'https://data.sportsdataverse.org' src").toString().trim().split('\n')) writeFileSync(p, readFileSync(p, 'utf8').replaceAll('https://data.sportsdataverse.org', 'http://127.0.0.1:5177'));
