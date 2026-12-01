// CSV for the site's downloads (Pro's compare export, Plus's game exports). RFC 4180 quoting,
// CRLF rows, and formula-injection defence: a text cell a spreadsheet would run as a formula gets
// a leading quote.

/**
 * One cell. null, undefined and non-finite numbers are empty. A string that starts with = + - @
 * (after any whitespace) or with a tab or CR, OWASP's list, gets a leading `'` so a spreadsheet
 * shows it as text; numbers keep their sign. A cell with a quote, comma or line break is quoted.
 */
export const csvCell = (v: unknown): string => {
    if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return '';
    const s = typeof v === 'string' && /^(\s*[=+\-@]|[\t\r])/.test(v) ? `'${v}` : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Rows (the header first) to one CSV document, CRLF line ends and a trailing CRLF. */
export function toCsv(rows: readonly (readonly unknown[])[]): string {
    return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
