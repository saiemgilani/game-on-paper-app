-- Customer sign-in log and first-seen dates, for the /admin Customers tab.
-- Apply as the postgres superuser:  sudo -u sdv psql -v ON_ERROR_STOP=1 -d sportsdataverse -f <this file>
-- (re-runnable: IF NOT EXISTS, CREATE OR REPLACE)
-- Until it is applied the tab says "not set up" and telemetry drops these rows; the API picks the tables up
-- within five minutes of this file being applied, with no restart (telemetry.py _columns, flush).
--
-- `who` is the customer's address as the Worker keys it (astro utils/pro.ts normalizeEmail). It does not outlive
-- the account: deleting the account erases its rows, and an email change moves them to the new address, through
-- gop.forget_signins below (gop_writer can otherwise only INSERT). Rows older than 13 months are pruned nightly
-- (sdv-db infra/postgresql/gop_prune.sql).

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
-- after this table existed (customers from before it). Changed only by gop.forget_signins.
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

-- Erase an address's rows (account deletion), or with move_to move them to its new address (email change).
-- Only rows from before the request, so one the Worker runs late (astro resources/signinLog.ts runForgets, 15 to 30
-- minutes on) never touches what a new account at that address writes since. signin_log.ts is when the API host
-- received the row, seconds after the attempt: 10 seconds past `until` covers that and the clocks. customer_seen's
-- first_seen is the database's now() at the host's flush (every few seconds; a failed flush drops, never delays):
-- a minute past `until`.
-- SECURITY DEFINER so gop_writer, which can only INSERT, can run this and nothing wider; search_path pinned.
-- One transaction, so the function is never executable by PUBLIC between its creation and the REVOKE.
BEGIN;
CREATE OR REPLACE FUNCTION gop.forget_signins(addr text, move_to text DEFAULT NULL, until timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer; log_cut timestamptz := until + interval '10 seconds'; seen_cut timestamptz := until + interval '1 minute';
BEGIN
    IF move_to = addr THEN RETURN 0; END IF;  -- a move onto itself would delete its own first-seen row
    IF move_to IS NULL THEN
        DELETE FROM gop.signin_log WHERE who = addr AND ts <= log_cut;
    ELSE
        UPDATE gop.signin_log SET who = move_to WHERE who = addr AND ts <= log_cut;
    END IF;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF move_to IS NOT NULL THEN
        -- the earlier first-seen date wins when the new address has one already
        INSERT INTO gop.customer_seen AS c (who, first_seen, source)
            SELECT move_to, first_seen, source FROM gop.customer_seen WHERE who = addr AND first_seen <= seen_cut
            ON CONFLICT (who) DO UPDATE SET first_seen = EXCLUDED.first_seen, source = EXCLUDED.source
            WHERE EXCLUDED.first_seen < c.first_seen;
    END IF;
    DELETE FROM gop.customer_seen WHERE who = addr AND first_seen <= seen_cut;
    RETURN n;
END $$;
REVOKE ALL ON FUNCTION gop.forget_signins(text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gop.forget_signins(text, text, timestamptz) TO gop_writer;
COMMIT;
