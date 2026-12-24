// Run from astro/. The build a preview viewer gets: every 'preview' flag on, gop-plus apart (it moves pages behind
// /pricing), as scripts/lighthouse-compare.mjs does; and the Data API read from the local captures.
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const { flagFiles } = await import(pathToFileURL(join(process.cwd(), 'scripts/lib/flag-sources.mjs')));
for (const f of flagFiles(process.cwd())) writeFileSync(f, readFileSync(f, 'utf8').replace(/(['"])([\w-]+)\1(\s*:\s*)(['"])preview\4/g, (m, q, k, c) => k === 'gop-plus' ? m : `${q}${k}${q}${c}'on'`));
for (const p of execSync("grep -rl 'https://data.sportsdataverse.org' src").toString().trim().split('\n')) writeFileSync(p, readFileSync(p, 'utf8').replaceAll('https://data.sportsdataverse.org', 'http://127.0.0.1:5177'));

// What the Print button did, step by step, in the mock's log (mock.mjs prints every request), and two shortcuts to
// tell a slow wait from a page Safari will not print: ?p=direct prints at once, ?p=wait only sleeps first.
const f = 'src/utils/printPage.ts';
const t = readFileSync(f, 'utf8')
    .replace('export async function printPage(): Promise<void> {', `const beat = (m: string) => { new Image().src = 'http://127.0.0.1:5177/beat?' + m + '&t=' + Math.round(performance.now()) + '&state=' + document.readyState + '&active=' + (navigator as any).userActivation?.isActive; };
for (const e of ['beforeprint', 'afterprint', 'pagehide', 'load']) window.addEventListener(e, () => beat(e));
window.addEventListener('error', (e) => beat('error=' + encodeURIComponent(e.message)));
const mode = new URLSearchParams(location.search).get('p');
export async function printPage(): Promise<void> {
    beat('click=' + location.pathname + '&mode=' + mode);
    if (mode === 'direct') { window.print(); beat('returned'); return; }
    if (mode === 'wait') { await sleep(1500); beat('calling'); window.print(); beat('returned'); return; }`)
    .replace('if (!printed) window.print();', `beat('calling&printed=' + printed); if (!printed) window.print(); beat('returned');`);
if (!t.includes("beat('calling&printed=")) throw new Error('printPage.ts changed: update this patch');
writeFileSync(f, t);
// the log's address, in this throwaway build's content policy only
const csp = 'src/utils/securityHeaders.ts';
writeFileSync(csp, readFileSync(csp, 'utf8').replace(`['img-src', ["'self'"`, `['img-src', ["'self'", 'http://127.0.0.1:5177'`));
