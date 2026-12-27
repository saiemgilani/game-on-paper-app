import { z } from 'astro/zod';
import { QA_LEAGUES } from '../utils/adminQa';

// The dashboard runs under the site's script policy. Do not probe dynamic code generation.
if (typeof window !== 'undefined') z.config({ jitless: true });

// Only decode the fields a tab consumes. A failed response must not render
// as a healthy, empty table. Nullable aggregates are common on quiet days.
const number = z.number();
const text = z.string();
const bool = z.boolean();
const id = z.union([text, number]);
const metric = number.nullable();
const match = { game_id: id.nullable(), matchup: text.nullish() };
const state = z.object({ period: metric, plays: metric, completed: bool, scores: z.array(number) });
const view = z.object({ period: metric, clock: text.nullable(), scores: z.array(number), state: text });

export const responses = {
  overview: z.object({
    reqPerMin: z.array(z.object({ m: text, n: number })),
    pct: z.array(z.object({ b: text, p50: metric, p95: metric, p99: metric })),
    statusMix: z.array(z.object({ klass: metric, n: number })),
    services: z.array(z.object({ ts: text, service: text, rss_mb: metric, cpu_pct: metric })),
    espn: z.object({ oks: number.optional(), total: number.optional() }),
    telemetry: z.object({ buffered: number, dropped: number }),
  }),
  audit: z.object({ recent: z.array(z.object({
    ts: text, actor: text.nullable(), action: text, detail: text.nullable(), ok: bool.nullable(),
  })) }),
  games: z.object({
    watchlist: z.array(z.object({
      ...match, away_score: metric, home_score: metric, status: text.nullable(), req_30m: metric,
      render_outcome: text.nullable(), cache_status: text.nullable(), espn_status: metric, espn_ms: metric, lints_flagged: number,
    })),
    gamesAgg: z.array(z.object({
      game_id: id, req_30m: number, p95_ms: metric, cache_hit: metric, degraded: number, failed: number,
    })),
    lastFetch: z.array(z.object({ game_id: id.nullable(), status: metric, duration_ms: metric })),
  }),
  guards: z.object({ marks: z.array(state.partial().extend({ game_id: id })) }),
  'source-override': z.object({
    ok: bool, error: text.optional(), truncated: bool.optional(),
    overrides: z.array(z.object({
      league: text, game_id: id, source: text.nullish(), actor: text.nullish(), set_at: text.nullish(),
    })).optional(),
  }),
  page: z.object({
    outcomes: z.array(z.object({ outcome: text, n: number })),
    latest: z.object({ render_outcome: text }).nullish(),
    missing: z.array(z.object({ dataset: text, n: number })),
    errors: z.array(z.object({ message: text, ts: text })),
  }),
  upstream: z.object({
    targets: z.array(z.object({ target: text, p50: metric, p95: metric, success: metric, total: number })),
    failures: z.array(z.object({ h: text, s5xx: number, timeouts: number, blocked: number.optional() })),
    slowest: z.array(z.object({ ...match, ts: text, target: text, duration_ms: metric, status: metric })),
  }),
  errors: z.object({
    groups: z.array(z.object({ ...match, signature: text.nullable(), service: text, n: number, last_seen: text })),
    recent: z.array(z.object({ ...match, ts: text, service: text, message: text, stack: text.nullable() })),
  }),
  dq: z.object({
    scorecard: z.array(z.object({ stat: text, n: number, exact: number, close: number, mean_delta: number, median_delta: number, worst: number })),
    lints: z.array(z.object({ stat: text, games_flagged: number, total: metric, last_seen: text })),
    by_version: z.array(z.object({ sdv_py_version: text.nullable(), sdv_py_sha: text.nullable(), stat: text, n: number, mean_delta: metric })),
    worst_games: z.array(z.object({ ...match, total_abs_delta: number, stats_off: number, checked_at: text, sdv_py_sha: text.nullable() })),
    game: z.array(z.object({ team_id: id.nullable(), stat: text, ours: metric, espn: metric, delta: metric })),
  }),
  qa: z.object({
    games: z.array(z.object({
      game_id: text, league: text.nullable(), matchup: text.nullable(), status: text.nullable(),
      away_score: metric, home_score: metric, last_poll: text, age_s: number,
      qa_ok: bool.nullable(), qa_errors: metric, qa_warnings: metric, qa_source: text.nullable(),
      qa_fallback: bool.nullable(), qa_rules: z.array(text).nullable(),
    })),
    rules: z.array(z.object({ rule: text, day: text, n: number, games: number })),
    totals: z.object({ checks: number, clean: number, games: number, fallbacks: number }).partial(),
    days: number,
  }),
  'qa-season': z.object({
    rows: z.array(z.object({
      game_id: text, league: z.enum(QA_LEAGUES), source: text.nullable(), processing_version: text.nullable(),
      n_errors: number, n_warnings: number, failed_rule_ids: z.array(text).nullable(),
    })),
    season: number, ok: bool,
  }),
  traffic: z.object({
    routes: z.array(z.object({ route_pattern: text.nullable(), n: number, p95: metric })),
    ips: z.array(z.object({ ip: text.nullable(), n: number, c4xx: number })),
    vitals: z.array(z.object({ name: text, p75: metric })),
  }),
  system: z.object({ series: z.array(z.object({ service: text, m: text, rss_mb: metric })) }),
  staleness: z.object({
    at: number, liveCount: number, config: z.object({ scoreboardRefresh: number, ttlMultiplier: number }),
    kvScoreboard: z.object({ age: metric, games: number }),
    games: z.array(z.object({
      id, name: text, espn: view, kvScoreboard: view.nullable(), highWater: state.nullable(),
      pbp: z.object({ state: state.nullable(), ms: number, error: text.nullable() }),
    })),
  }),
  version: z.object({
    app_version: text.nullable(),
    python: z.object({
      status: text.optional(), sportsdataverse: z.object({ version: text.nullish(), sha: text.nullish() }).nullish(),
    }).nullish(),
  }),
  preview: z.object({ enabled: bool }),
  'preview-link': z.object({ ok: z.literal(true), url: text }),
};

export const writeResult = z.object({
  ok: bool, error: text.optional(), purged: bool.optional(), queued: bool.optional(), results: z.record(text, z.unknown()).optional(),
});

export type ResponseFor<K extends keyof typeof responses> = z.output<typeof responses[K]>;

export function api<K extends keyof typeof responses>(name: K, qs?: string, init?: RequestInit): Promise<ResponseFor<K>>;
export async function api(name: keyof typeof responses, qs = '', init?: RequestInit) {
  const response = await fetch(`/admin/api/${name}${qs}`, init);
  if (!response.ok) throw new Error(`Admin ${name} returned ${response.status}`);
  return responses[name].parse(await response.json());
}
