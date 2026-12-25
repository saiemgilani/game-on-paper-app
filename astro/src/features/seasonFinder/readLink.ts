/**
 * The signature on a link the AI reader made (`by=ai`, ACC-2026-0457). Such a link carries its own search beside the question, and
 * the page says a model read the one into the other, so an unsigned or edited link must not say it: the page then reads the question
 * by its rules, as it does for any other link. PRO_COOKIE_SECRET, with a purpose of its own (utils/preview.ts hmacHex).
 */
import { hmacHex } from '../../utils/preview';
import { ASK_PARAM } from './ask';
import { seasonFinderSearch, type FinderOptions, type SeasonFinderFilter } from './filters';

/** `by=ai`: the link's own search is what a model read in `ask`; `unused` is what it said the form can't express, `sig` covers all of it. */
export const BY_PARAM = 'by', UNUSED_PARAM = 'unused', SIG_PARAM = 'sig';

/** What the page would run and print: the search in its shortest form, so parameter order and defaults don't matter. */
const message = (options: FinderOptions, filter: SeasonFinderFilter, question: string, unused: string) =>
    `gop-season-read:${JSON.stringify([options.kind, options.league, seasonFinderSearch(filter, options), question.trim(), unused])}`;

/** The signed query string of a reading, without the `?`. */
export async function signedReadLink(secret: string, options: FinderOptions, filter: SeasonFinderFilter, question: string, unused: string[]): Promise<string> {
    const q = new URLSearchParams(seasonFinderSearch(filter, options));
    const left = unused.join('|');
    q.set(ASK_PARAM, question);
    q.set(BY_PARAM, 'ai');
    if (left) q.set(UNUSED_PARAM, left);
    q.set(SIG_PARAM, await hmacHex(secret, message(options, filter, question, left)));
    return q.toString();
}

/** Whether `params` is a link signedReadLink made for this page, unchanged. */
export async function isSignedRead(params: URLSearchParams, secret: string | undefined, options: FinderOptions, filter: SeasonFinderFilter, question: string): Promise<boolean> {
    const sig = params.get(SIG_PARAM);
    if (params.get(BY_PARAM) !== 'ai' || !secret || !sig) return false;
    const expected = await hmacHex(secret, message(options, filter, question, params.get(UNUSED_PARAM) ?? ''));
    if (sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
}
