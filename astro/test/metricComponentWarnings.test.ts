import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import { expect, test } from 'vitest';

test.each([
    'charts/OpponentBarChart',
    'dropdowns/TeamMetricDropdown',
    'game/metrics/BinionBoxScore',
    'nba/ShareGraphicBuilder',
])('%s keeps prop reads reactive and exposes valid accessibility semantics', (component) => {
    const filename = `src/components/${component}.svelte`;
    const { warnings } = compile(readFileSync(filename, 'utf8'), { filename, generate: false });
    expect(warnings.filter(w => w.code === 'state_referenced_locally' || w.code.startsWith('a11y_'))
        .map(w => w.message)).toEqual([]);
});
