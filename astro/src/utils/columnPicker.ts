// ACC-2026-0454 ('hide-columns'): the leaderboards' column picker. columnPicker.inline.js (read with ?raw) has the whole
// behaviour and its rules; this only turns it into the inline script components/leaderboards/ColumnPickerTools.astro
// renders right after the picker's markup.

/** The inline script, without its whole-line comments and indentation (neither is a byte a reader needs): it takes the element just before the <script> as the picker. */
export const columnPickerScript = (source: string): string =>
    `${source.replace(/^\s*\/\/.*\r?\n/gm, '').replace(/^[ \t]+/gm, '').trim()}(document, document.currentScript.previousElementSibling);`;
