/** How the hockey pages write their numbers. */
const signedTo = (digits: number) => (v: number | null) => {
    if (v === null) return '–';
    const s = Math.abs(v).toFixed(digits);
    return Number(s) === 0 ? s : `${v > 0 ? '+' : '−'}${s}`;
};
export const signed1 = signedTo(1);
export const signed2 = signedTo(2);
export const plain1 = (v: number | null) => (v === null ? '–' : v.toFixed(1));
export const plain2 = (v: number | null) => (v === null ? '–' : v.toFixed(2));
export const whole = (v: number | null) => (v === null ? '–' : Math.round(v).toLocaleString('en-US'));
const day = (iso: string, options: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
export const longDate = (iso: string) => day(iso, { month: 'long', day: 'numeric', year: 'numeric' });
export const weekday = (iso: string) => day(iso, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
export const easternTime = (utc: string) => (Number.isNaN(Date.parse(utc)) ? '' : `${new Date(utc).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })} ET`);
export const percent = (p: number) => `${Math.round(p * 100)}%`;
