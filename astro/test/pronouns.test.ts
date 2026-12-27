// NM-0899: the basketball pages are one set of components over four leagues, so copy about a player follows the league's
// `pronoun` (basketball/config.ts pronounWords) and text all four share says "the player". A fixed "his" on a shared
// component reads wrong on every WNBA and women's college page.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { BASKETBALL, pronounWords } from '../src/basketball/config';
import { BOARDS, TEAM_GROUPS, boardSpec } from '../src/utils/leaderboards';
import { impactPanel } from '../src/utils/playerImpact';
import glossary from '../src/static/glossary-basketball.json';

const MALE = /\b(he|him|his|himself)\b/i;
const WOMEN = ['wnba', 'wbb'] as const;
const SRC = new URL('../src/', import.meta.url);
/** panels only the NBA has: Synergy play types and matchups (hasPlayTypes), and /nba/series/scorers */
const NBA_ONLY = new Set(['components/nba/PlayerPlayTypes.astro', 'components/nba/PlayoffScorers.astro']);

const files = (dir: string): string[] => readdirSync(new URL(dir, SRC), { withFileTypes: true, recursive: true })
    .filter((f) => f.isFile() && /\.(astro|svelte)$/.test(f.name))
    .map((f) => `${f.parentPath.replace(/\\/g, '/').split('/src/')[1].replace(/\/$/, '')}/${f.name}`);
/** the file's own words: no comments, no `{his}` or `${his}` slots, no pronoun type, default or destructuring */
const fixedText = (path: string) => readFileSync(new URL(path, SRC), 'utf8')
    .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '')
    .split(/\r?\n/).map((l) => l.replace(/(^|\s)\/\/.*$/, '')
        .replace(/const \{[^}]*\} = pronounWords\(.*$/, '')
        .replace(/\$?\{(he|him|his|His)\}/g, '')
        .replace(/pronoun\??(: | = )'his'( \| 'her')?/g, '')).join('\n');

describe('a player\'s words follow the league', () => {
    test('the words', () => {
        expect(pronounWords(BASKETBALL.nba.pronoun)).toEqual({ he: 'he', him: 'him', his: 'his', His: 'His' });
        for (const l of WOMEN) expect(pronounWords(BASKETBALL[l].pronoun)).toEqual({ he: 'she', him: 'her', his: 'her', His: 'Her' });
    });
    test('no shared basketball component has a fixed "he", "him" or "his"', () => {
        const all = [...files('components/nba/'), ...['components/leaderboards/', 'components/search/'].flatMap(files).filter((f) => /\/Bball[^/]*$/.test(f)), ...files('components/routes/').filter((f) => /\/(Nba|Basketball|Bball)[^/]*$/.test(f))];
        expect(all.length).toBeGreaterThan(60);
        for (const f of NBA_ONLY) expect(all).toContain(f);
        expect(all.filter((f) => !NBA_ONLY.has(f) && MALE.test(fixedText(f)))).toEqual([]);
    });
    test("no women's leaderboard column help has one either", () => {
        const cols = WOMEN.flatMap((l) => [...BOARDS.flatMap((b) => TEAM_GROUPS.map((g) => boardSpec(b, l, g))), boardSpec('impact', l, 'ratings', 'current')]).flatMap((s) => s.cols);
        expect(cols.some((c) => c.key === 'season_o') && cols.some((c) => c.key === 'rating')).toBe(true);
        expect(cols.filter((c) => MALE.test(JSON.stringify(c))).map((c) => c.key)).toEqual([]);
    });
    test('the Impact panel\'s measure help is shared by the league pages, so it is neutral', () => {
        const hovers = [false, true].flatMap((relabel) => impactPanel([{} as never], false, relabel)!.measures.map((m) => m.hover));
        expect(hovers.join(' ')).toContain('Kalman-filtered');
        expect(hovers.filter((h) => MALE.test(h))).toEqual([]);
    });
    test('the glossary: an entry a women\'s league shows is neutral, its notes too', () => {
        const entries = Object.values(glossary as unknown as Record<string, any[]>).flat();
        const shared = entries.filter((e) => !e.leagues || WOMEN.some((l) => e.leagues.includes(l)));
        expect(shared.length).toBeGreaterThan(20);
        expect(shared.filter((e) => MALE.test(e.definition) || WOMEN.some((l) => MALE.test(e.leagueNotes?.[l] ?? ''))).map((e) => e.term)).toEqual([]);
    });
});
