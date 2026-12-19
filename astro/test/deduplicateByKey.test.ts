import { expect, test } from 'vitest';
import { deduplicateByKey } from '../src/utils/misc';

test('deduplication keeps the first row even for keys inherited from Object', () => {
    const rows = ['hasOwnProperty', '__proto__', 'constructor', '__proto__', 'hasOwnProperty']
        .map((key, index) => ({ key, index }));
    expect(deduplicateByKey(rows, 'key')).toEqual(rows.slice(0, 3));
});
