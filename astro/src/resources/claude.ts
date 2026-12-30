/**
 * The Worker's Claude API calls (ANTHROPIC_API_KEY, docs/secrets.md), with a monthly ceiling. One caller: the season finders'
 * question reader (features/seasonFinder/read.ts). Without the key nothing is called.
 */
import { monthlyBudget } from './seasonMonthlyBudget';
import { readerKV } from './seasonReaderKV';
import Anthropic from '@anthropic-ai/sdk';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';

/** The models a caller may name, with US dollars per million tokens in, read from the cache, and out (Anthropic's prices, read 2026-12-23). */
export const CLAUDE_MODELS = {
    'claude-haiku-5-5': { in: 0.1, read: 0.01, out: 0.5 },
    'claude-sonnet-5-6': { in: 2, read: 0.1, out: 10 },
    'claude-opus-5-6': { in: 4, read: 0.2, out: 20 },
} as const;
export type ClaudeModel = keyof typeof CLAUDE_MODELS;
export const isClaudeModel = (m: unknown): m is ClaudeModel => typeof m === 'string' && Object.hasOwn(CLAUDE_MODELS, m);

/** The site stops asking for the month at this much, in dollars. The same limit belongs on the key's organization (ACC-2026-0457). */
export const CLAUDE_MONTHLY_USD = 50;
const TIMEOUT_MS = 25_000;
const spendKey = (now: Date) => `claude:spend:${now.toISOString().slice(0, 7)}`;

export interface ClaudeSpend { usd: number; calls: number }
/** The configured counter, including nonrefundable estimates in shared mode. */
export async function claudeSpend(now = new Date()): Promise<ClaudeSpend | null> {
    const counter = getSecret('SEASON_READER_COUNTER');
    if (counter === undefined) return kvSpend(now);
    if (counter !== 'r2-v1') return null;
    try {
        const { calls, usd } = await monthlyBudget(env.PRO_BUCKET, now);
        return { calls, usd };
    } catch { return null; }
}

async function kvSpend(now: Date): Promise<ClaudeSpend | null> {
    try {
        const text = await readerKV(env.GOP_ADMIN.get(spendKey(now), 'text'));
        if (text === null) return { usd: 0, calls: 0 };
        const v = JSON.parse(text) as Partial<ClaudeSpend> | null;
        if (!v) return null;
        if (typeof v.usd !== 'number' || !Number.isFinite(v.usd) || v.usd < 0
            || typeof v.calls !== 'number' || !Number.isSafeInteger(v.calls) || v.calls < 0) return null;
        return { usd: v.usd, calls: v.calls };
    } catch { return null; }
}

export type ClaudeAnswer = { ok: true; json: unknown; usd: number; model: ClaudeModel } | { ok: false; reason: 'unset' | 'ceiling' | 'failed' | 'unavailable'; unbilled?: true; detail?: string; usd: number };

/** Room for the thinking these models always do, which bills as output. */
const MAX_TOKENS = 4000;

/** Provisional dollars for the output limit and estimated input tokens. Only the provider limit can enforce a hard cap. */
export const claudeMost = (model: ClaudeModel, system: string, user: string, schema: object) => ((system.length + user.length + JSON.stringify(schema).length) / 2 * CLAUDE_MODELS[model].in * 1.25 + MAX_TOKENS * CLAUDE_MODELS[model].out) / 1_000_000;

type ClaudeRequest = { startBy?: number; model: ClaudeModel; system: string; user: string; schema: Record<string, unknown> };

// Different questions have different R2 claims. Keep their KV debits and
// corrections from overlapping inside this isolate. KV mode still races
// across Workers. Retain the provider limit and admin-only access in both modes.
let spending = false;
export async function askClaude(request: ClaudeRequest): Promise<ClaudeAnswer> {
    // The standalone evaluator has an isolated mock KV and its own held +
    // spent budget across concurrent calls. It never uses the Worker's KV.
    if (request.startBy === undefined) return requestClaude(request);
    if (!Number.isFinite(request.startBy) || request.startBy <= Date.now()) {
        return { ok: false, reason: 'unavailable', detail: 'reservation deadline', usd: 0 };
    }
    if (spending) return { ok: false, reason: 'unavailable', detail: 'spend in progress', usd: 0 };
    spending = true;
    try {
        return await requestClaude(request);
    } finally {
        spending = false;
    }
}

async function requestClaude({ model, system, user, schema, startBy }: ClaudeRequest): Promise<ClaudeAnswer> {
    const apiKey = getSecret('ANTHROPIC_API_KEY');
    if (!apiKey) return { ok: false, reason: 'unset', usd: 0 };
    const now = new Date();
    // A delayed spend-store response must never start a provider call
    // outside the reservation window. The offline evaluator has no lease.
    // A KV reservation, like an R2 debit, belongs only to the UTC month
    // it was read in. Never start a call after rollover on the old budget.
    const expired = () => startBy !== undefined && (Date.now() >= startBy || spendKey(new Date()) !== spendKey(now));
    const stale = { ok: false, reason: 'unavailable', detail: 'reservation deadline', usd: 0 } as const;
    const counter = startBy === undefined ? undefined : getSecret('SEASON_READER_COUNTER');
    const budget = counter === 'r2-v1'
        ? await monthlyBudget(env.PRO_BUCKET, now).catch(() => null)
        : null;
    const spent = counter === undefined ? await kvSpend(now) : budget;
    if (expired()) return stale;
    if (!spent || spent.calls === Number.MAX_SAFE_INTEGER || spent.usd >= CLAUDE_MONTHLY_USD) return { ok: false, reason: 'ceiling', detail: spent ? undefined : 'the spend could not be read', usd: 0 };
    const price = CLAUDE_MODELS[model];
    // Refuse a call that cannot fit, even if the previous spend is below
    // the ceiling. This estimate also stays charged on ambiguous timeouts.
    const most = claudeMost(model, system, user, schema);
    if (spent.usd + most > CLAUDE_MONTHLY_USD) return { ok: false, reason: 'ceiling', usd: 0 };
    const write = (usd: number) => readerKV(env.GOP_ADMIN.put(spendKey(now), JSON.stringify({ usd: spent.usd + usd, calls: spent.calls + 1 }), { expirationTtl: 400 * 86_400 }));
    try {
        if (budget) {
            if (startBy === undefined || !await budget.reserve(most, CLAUDE_MONTHLY_USD, startBy)) return { ok: false, reason: 'ceiling', usd: 0 };
        } else await write(most);
    } catch { return { ok: false, reason: 'ceiling', detail: 'the spend could not be written', usd: 0 }; }
    // If the provisional spend write took too long, keep the conservative
    // debit. A stale refund could overwrite a newer spend total.
    if (expired()) return stale;
    const record = async (usd: number) => {
        if (!budget) {
            try { await write(usd); } catch { console.error('season spend: correction failed'); }
        }
        return usd;
    };
    let message: Anthropic.Message;
    try {
        // no retry: a request that timed out here may still be running, and billed, there
        message = await new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 0 }).messages.create({
            model, max_tokens: MAX_TOKENS,
            // the same for every call, so a second one within five minutes reads it at a tenth of the price or less
            system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
            messages: [{ role: 'user', content: user }],
            output_config: { effort: 'low', format: { type: 'json_schema', schema } },
        });
    } catch (e) {
        // the API's own refusal (a status) is not billed; anything else may have been, so it counts at its most
        const answered = e instanceof Anthropic.APIError && typeof e.status === 'number';
        const usd = answered ? await record(0) : most;
        // the SDK's message names the status and the error, never the key
        return { ok: false, reason: 'failed', unbilled: answered ? true : undefined, detail: answered ? `HTTP ${(e as InstanceType<typeof Anthropic.APIError>).status}` : 'no answer', usd };
    }
    // An incomplete provider receipt cannot justify replacing the
    // provisional debit. Keep the claim and the normal failure cooldown.
    const u = message?.usage;
    if (!u || ![u.input_tokens, u.output_tokens, u.cache_creation_input_tokens ?? 0, u.cache_read_input_tokens ?? 0]
        .every(n => Number.isSafeInteger(n) && n >= 0)) {
        return { ok: false, reason: 'failed', detail: 'invalid usage', usd: most };
    }
    const usd = await record(((u.input_tokens + (u.cache_creation_input_tokens ?? 0) * 1.25) * price.in + (u.cache_read_input_tokens ?? 0) * price.read + u.output_tokens * price.out) / 1_000_000);
    // a refusal or an answer cut short is billed all the same
    if (message.stop_reason !== 'end_turn') return { ok: false, reason: 'failed', detail: `stopped: ${message.stop_reason}`, usd };
    if (!Array.isArray(message.content) || !message.content.every(b =>
        (b?.type === 'text' && typeof b.text === 'string')
        || (b?.type === 'thinking' && typeof b.thinking === 'string')
        || (b?.type === 'redacted_thinking' && typeof b.data === 'string'))) {
        return { ok: false, reason: 'failed', detail: 'invalid content', usd };
    }
    const text = message.content.map(b => b.type === 'text' ? b.text : '').join('');
    try { return { ok: true, json: JSON.parse(text), usd, model }; } catch { return { ok: false, reason: 'failed', detail: 'not JSON', usd }; }
}
