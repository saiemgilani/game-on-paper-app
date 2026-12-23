import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { preProcessFile } from 'typescript';
import { snapshotTTL } from '../src/features/playoffPicture/snapshotTTL';

// The cache key builder and non-page consumers load these modules too.
test.each([
    ['gameFinder/filters.ts', ['../../utils/league']],
    ['seasonFinder/filters.ts', ['../../utils/conferenceLadder', '../../utils/conferenceFilter', '../../utils/statSearch']],
    ['playoffPicture/basketball/standings.ts', ['./types']],
    ['playoffPicture/nfl/standings.ts', ['./types']],
    ['playoffPicture/basketball/types.ts', []],
    ['playoffPicture/nfl/types.ts', []],
    ['playoffPicture/snapshotTTL.ts', []],
] as const)('%s keeps its direct dependencies local to the domain', (path, allowed) => {
    const source = readFileSync(new URL('../src/features/' + path, import.meta.url), 'utf8');
    const imports = preProcessFile(source).importedFiles.map(file => file.fileName);
    expect(imports.filter(name => !(allowed as readonly string[]).includes(name))).toEqual([]);
});

test('an empty snapshot is retried sooner than a published day', () => {
    expect(snapshotTTL({ data: [] })).toBe(60);
    const capture = readFileSync(new URL('./fixtures/nfl-playoff-picture-2025.json.gz', import.meta.url));
    const { standings } = JSON.parse(gunzipSync(capture).toString());
    expect(snapshotTTL({ data: standings })).toBe(6 * 60 * 60);
});
