-- Read-only pre-activation check for the two empty application databases.
-- Run independently against each writer. Only one row with all true flags
-- counts. This check grants no access and does not qualify an active service.
WITH targets(name) AS (
  VALUES ('sdv_accounts'), ('gop_accounts')
), expected AS (
  SELECT name || '_' || kind AS username, slots
  FROM targets CROSS JOIN (VALUES ('reader',3),('writer',2),('migrator',1)) AS b(kind,slots)
), databases AS (
  SELECT d.* FROM pg_database d JOIN targets ON targets.name = d.datname
), roles AS (
  SELECT r.*, e.slots FROM expected e JOIN pg_roles r ON r.rolname = e.username
)
SELECT
  current_database() = 'gop_accounts'
    AND NOT pg_is_in_recovery()
    AND current_setting('transaction_read_only') = 'on'
    AND EXISTS (SELECT FROM pg_stat_ssl WHERE pid = pg_backend_pid() AND ssl)
    AS connection_verified,
  (SELECT count(*) = 2 AND bool_and(datconnlimit = 7 AND datallowconn AND NOT datistemplate)
    FROM databases)
    AND NOT EXISTS (
      SELECT FROM databases d,
        aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) acl
      WHERE acl.grantee = 0
    ) AS databases_restricted,
  (SELECT count(*) = 6 AND bool_and(
      rolconnlimit = slots AND NOT (rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole
        OR rolsuper OR rolreplication OR rolbypassrls)
    ) FROM roles)
    AND NOT EXISTS (
      SELECT FROM roles r JOIN pg_auth_members m ON m.member = r.oid
    )
    AND NOT EXISTS (
      SELECT FROM roles r CROSS JOIN databases d
      WHERE has_database_privilege(r.oid, d.oid, 'CONNECT,CREATE,TEMPORARY')
    ) AS roles_disabled,
  EXISTS (SELECT FROM pg_namespace WHERE nspname = 'public')
    AND NOT EXISTS (
      SELECT FROM pg_namespace n,
        aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) acl
      WHERE n.nspname = 'public' AND acl.grantee = 0
    ) AS public_schema_restricted,
  NOT EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
      AND c.relkind IN ('r','p','f','m','v','S')
      AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
        AND d.objid = c.oid AND d.deptype = 'e')
  ) AS no_application_relations;
