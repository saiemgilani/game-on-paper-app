// The return-to cookie's name and life, on their own so a page script can import them without utils/plus.ts (which reads
// server-only modules). What it is for: utils/plus.ts "Return-to after sign-in".
export const PLUS_NEXT_COOKIE = 'gop_plus_next';
/** Long enough to read the pricing card, ask for a link and open it (a link is good for 15 minutes). */
export const PLUS_NEXT_TTL_S = 30 * 60;
