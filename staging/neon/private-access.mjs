// Synthetic, server-side, one subject per short-lived private binding.
// The caller supplies a dedicated pool. No host or identity comes from HTTP.
import { timingSafeEqual } from "node:crypto";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const secret = /^[a-f0-9]{64}$/;
const reply = (status, data = {}) => Response.json(data, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export function accessRoute(pool, binding) {
  return service(pool, binding, false);
}

export function withdrawRoute(pool, binding) {
  return service(pool, binding, true);
}

function service(pool, { key, expires, run, actor, enrollment }, withdraw) {
  const method = withdraw ? "POST" : "GET";
  const path = withdraw ? "/v1/gop/withdraw" : "/v1/gop/access";
  const statement = withdraw
    ? "select gop_stage.private_withdraw($1,$2,$3,$4) as result where current_user = 'gop_worker11' "
    : "select gop_stage.private_access($1,$2,$3,$4) as result where current_user = 'gop_route_reader' ";
  const remaining = expires - Date.now();
  if (!Number.isSafeInteger(expires) || remaining <= 0 || remaining > 900000 ||
      typeof key !== "string" || !secret.test(key) ||
      typeof run !== "string" || !uuid.test(run) ||
      typeof enrollment !== "string" || !uuid.test(enrollment) ||
      typeof actor !== "string" || !/^fixture-[a-f0-9]{32}$/.test(actor)) {
    throw new Error("Invalid synthetic binding");
  }
  const credential = Buffer.from(key, "hex");
  return async request => {
    const url = new URL(request.url);
    const profile = withdraw && url.pathname === "/v1/gop/signout";
    if (request.method !== method || (!profile && url.pathname !== path) || url.search ||
        (request.body && (!withdraw || request.headers.get("content-length") !== "0"))) return reply(404);
    const auth = request.headers.get("authorization") ?? "";
    if (!auth.startsWith("Bearer ") || !secret.test(auth.slice(7)) ||
        !timingSafeEqual(Buffer.from(auth.slice(7), "hex"), credential) || Date.now() >= expires) {
      return reply(401);
    }
    // Reject a credential paired with the wrong client configuration.
    if (request.headers.get("x-trial-actor") !== actor ||
        request.headers.get("x-trial-run") !== run) return reply(403);
    const issued = request.headers.get("x-trial-issued");
    if (!issued || !/^[1-9][0-9]{0,10}$/.test(issued)) return reply(403);
    if (request.signal.aborted) return reply(503);
    try {
      const { rows } = await pool.query(
        (profile ? "select gop_stage.private_signout($1,$2,$3,$4) as result where current_user = 'gop_worker11' " :
          statement) + "and current_user = session_user " +
        "and current_database() in ('gop_worker_trial','gop_synthetic_ha') and not pg_is_in_recovery()",
        [run, actor, enrollment, issued],
      );
      if (rows.length !== 1 || Date.now() >= expires || request.signal.aborted) return reply(503);
      const result = rows[0].result;
      if (profile) {
        if (result !== "ended" && result !== "replayed") return reply(503);
        return reply(200, { result });
      }
      if (withdraw) return reply(result === true ? 200 : 503);
      if (result?.status === 404) return reply(404);
      if (result?.status !== 200 || ![null, "plus", "pro", "analyst", "program", "agency"].includes(result.tier)) {
        return reply(503);
      }
      return reply(200, { tier: result.tier });
    } catch {
      return reply(503);
    }
  };
}
