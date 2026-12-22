import { readFileSync } from 'node:fs';
import { checkCitation, glossaryLinks } from './lib/glossary-links.mjs';

const entries = ['glossary', 'glossary-basketball'].flatMap(file =>
    Object.values(JSON.parse(readFileSync(new URL(`../src/static/${file}.json`, import.meta.url), 'utf8'))).flat());
const links = glossaryLinks(entries);
console.log(`Checking ${links.size} distinct external citations`);
for (const [url, terms] of links) {
    const status = await checkCitation(url);
    if (status === 'ok') continue;
    const broken = status.startsWith('broken');
    console.log(`::${broken ? 'error' : 'warning'}::${status} for ${[...terms].join(', ')} at ${url}`);
    if (broken) process.exitCode = 1;
}
