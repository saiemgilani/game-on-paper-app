-- Customer sign-in log and first-seen dates, for the /admin Customers tab.
-- Apply as the postgres superuser:  sudo -u sdv psql -d sportsdataverse -f <this file>
-- Until it is applied the tab says "not set up" and telemetry drops these rows (telemetry.py _columns).
--
-- `who` is the first 32 hex characters of sha256(canonical email), never the address: the Worker deletes a
-- customer's rows on request (account deletion, email change) and gop_writer can only INSERT, so an address
-- stored here would outlive its account. /admin joins the hash back to an address from the entitlement keys.

CREATE TABLE IF NOT EXISTS gop.signin_log (
    id      bigserial PRIMARY KEY,
    ts      timestamptz NOT NULL DEFAULT now(),
    who     text,              -- null when no valid address was given (a dead link, a refused form)
    step    text NOT NULL,     -- request (a sign-in link was asked for) | signin (a session was or was not opened)
    method  text NOT NULL,     -- email | google
    ok      boolean NOT NULL,  -- request: the link was mailed; signin: the session opened
    reason  text,              -- why not, when ok is false (astro resources/signinLog.ts)
    ip_net  text               -- coarse: an IPv4 /24 or an IPv6 /64, never the address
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
-- SELECT too: INSERT ... ON CONFLICT reads the key
GRANT SELECT, INSERT ON gop.customer_seen TO gop_writer;
GRANT SELECT ON gop.customer_seen TO gop_reader;
