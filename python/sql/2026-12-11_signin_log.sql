-- Customer sign-in log and first-seen dates, for the /admin Customers tab.
-- Apply as the postgres superuser:  sudo -u sdv psql -d sportsdataverse -f <this file>
-- Until it is applied the tab says "not set up" and telemetry drops these rows; the API picks the tables up
-- within five minutes of this file being applied, with no restart (telemetry.py _columns, flush).
--
-- `who` is the first 32 hex characters of sha256(canonical email), never the address: gop_writer can only
-- INSERT, so the Worker cannot remove a row when an account is deleted or its address changes, and an address
-- stored here would outlive its account. /admin joins the hash back to an address from the entitlement keys.
-- It is a pseudonym, not a secret: someone who can read this table and already knows an address can check it.

CREATE TABLE IF NOT EXISTS gop.signin_log (
    id      bigserial PRIMARY KEY,
    ts      timestamptz NOT NULL DEFAULT now(),
    who     text,              -- null when no valid address was given (a dead link, a refused form)
    step    text NOT NULL,     -- request (a sign-in link was asked for) | signin (a session was or was not opened)
    method  text NOT NULL,     -- email | google
    ok      boolean NOT NULL,  -- request: the link was mailed; signin: the session opened
    reason  text,              -- why not, when ok is false (astro resources/signinLog.ts)
    ip_net  text               -- coarse: an IPv4 /24 or an IPv6 /48, never the address
);
CREATE INDEX IF NOT EXISTS signin_log_ts_idx ON gop.signin_log (ts DESC);
CREATE INDEX IF NOT EXISTS signin_log_who_idx ON gop.signin_log (who, ts DESC);

-- One row per customer, written once: when its entitlement row is first created, or at its first sign-in
-- after this table existed (customers from before it). Never updated.
CREATE TABLE IF NOT EXISTS gop.customer_seen (
    who         text PRIMARY KEY,
    first_seen  timestamptz NOT NULL DEFAULT now(),
    source      text           -- entitlement | signin
);

GRANT INSERT ON gop.signin_log TO gop_writer;
GRANT USAGE ON SEQUENCE gop.signin_log_id_seq TO gop_writer;
GRANT SELECT ON gop.signin_log TO gop_reader;
-- INSERT only: ON CONFLICT DO NOTHING names no conflict target, so it needs no SELECT
GRANT INSERT ON gop.customer_seen TO gop_writer;
GRANT SELECT ON gop.customer_seen TO gop_reader;
