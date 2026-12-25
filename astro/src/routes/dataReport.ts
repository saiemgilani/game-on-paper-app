// /report-error ('data-error-report', ACC-2026-0614): anyone can say which number on which page looks wrong. The report is
// a post in the team's feedback forum (resources/feedbackPost.ts), typed `data` and marked as a public, unverified one.
//
// No name, address or browser is asked for, kept or sent on, so there is nobody to reply to and the page says so. The spam
// limits, in order: 5 posts a minute per IP, a 16 KB body, a hidden field, Turnstile (once its keys are set) and
// DATA_REPORTS_PER_DAY for the whole site.
import type { AstroGlobal } from 'astro';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { sendReport, trackReport } from '../resources/feedbackPost';
import { claimDataReportSlot } from '../resources/pro';
import { capRequest, ipRateKey, tooLarge, webhookUrl } from '../utils/feedback';
import { DATA_REPORT_FIELDS, dataReport, readDataReport, type DataReportValues } from '../utils/dataReport';
import { setNoindex } from '../utils/seo';
import { TURNSTILE_FIELD, verifyTurnstile } from '../utils/turnstile';

export type DataReportState = 'new' | 'sent' | 'human' | 'full' | 'failed' | 'unsure' | { invalid: string };
export interface DataReportPrep { state: DataReportState; values: DataReportValues }

const refuse = (status: number, text: string, headers: Record<string, string> = {}) =>
    new Response(text, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export async function prepareDataReport(Astro: Pick<AstroGlobal, 'request' | 'response' | 'locals' | 'url'>): Promise<DataReportPrep | Response> {
    const { request, url } = Astro;
    Astro.response.headers.set('Cache-Control', 'no-store');
    setNoindex(Astro);
    const values = Object.fromEntries(Object.keys(DATA_REPORT_FIELDS).map((k) => [k, ''])) as DataReportValues;
    if (request.method !== 'POST') return { state: 'new', values };

    const sentOrigin = request.headers.get('origin');
    if (sentOrigin !== null && sentOrigin !== url.origin) return refuse(403, 'Cross-origin request');
    const ip = request.headers.get('cf-connecting-ip');
    // before the body is read; the limiter fails open
    const rate = (env as unknown as { DATA_REPORT_RATE?: RateLimit }).DATA_REPORT_RATE;
    let limited = false;
    try { limited = !!rate && !(await rate.limit({ key: `data-report:${ipRateKey(ip ?? 'unknown')}` })).success; } catch (e) { console.warn(`data report limiter failed open: ${e}`); }
    if (limited) return refuse(429, 'Too many requests: try again in a minute.', { 'Retry-After': '60' });

    let form: FormData;
    try {
        const capped = await capRequest(request, 16 * 1024);
        if (!capped) return tooLarge();
        form = await capped.formData();
    } catch { return { state: { invalid: "The report didn't arrive in full. Try again." }, values }; }
    if (form.get('website')) return { state: 'sent', values };  // the hidden field: a bot filled it, so drop it quietly

    const read = readDataReport((k) => form.get(k), url.origin);
    const back = (state: DataReportState): DataReportPrep => ({ state, values: read.values });
    if (read.error) return back({ invalid: read.error });
    if (!await verifyTurnstile({
        siteKey: getSecret('TURNSTILE_SITE_KEY'), secret: getSecret('TURNSTILE_SECRET_KEY'), token: form.get(TURNSTILE_FIELD),
        ip, action: 'data-report', hostname: url.hostname,
    })) return back('human');
    const hook = webhookUrl(getSecret('DISCORD_INBOX_WEBHOOK_URL'));
    if (!hook) { console.error('data report: DISCORD_INBOX_WEBHOOK_URL is not set'); return back('failed'); }
    if (!await claimDataReportSlot()) return back('full');

    const report = dataReport(read.values, read.page);
    const { status, threadId } = await sendReport(hook, report);
    if (status < 200 || status >= 300) return back(status ? 'failed' : 'unsure');
    await trackReport(Astro.locals, threadId, report);
    return { state: 'sent', values };
}
