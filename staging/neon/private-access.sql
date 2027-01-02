-- Install as the synthetic schema owner after queue.sql.
begin;
do $guard$
begin
    if current_database() not in ('gop_worker_trial','gop_synthetic_ha')
        or exists (select 1 from pg_roles where rolname='gop_route_reader' and
            (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication)) then
        raise exception 'Dedicated Worker trial required';
    end if;
end $guard$;

-- One operator-issued lease for the isolated reader. A new server must
-- never accept a lease copied from its predecessor during a restore.
create table gop_stage.private_lease (
    singleton boolean primary key default true check (singleton),
    enrollment uuid not null default gen_random_uuid(),
    batch uuid not null, actor text not null,
    started timestamptz not null default pg_postmaster_start_time(),
    issued timestamptz not null default clock_timestamp()
);
revoke all on gop_stage.private_lease from public, gop_route_reader;

-- Use the queue-aware read under the same locks. Return no billing records,
-- customer profile, raw entitlement, account identifier or quota history.
create function gop_stage.private_access(batch uuid, actor text, enrollment uuid, issued_s bigint)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
    result jsonb;
begin
    perform 1 from gop_stage.private_lease l
    where l.batch=$1 and l.actor=$2 and l.enrollment=$3
      -- Cookie time is in seconds. Never admit a cookie from the grant
      -- second or earlier, even after a restore with stale session caches.
      and $4 > floor(extract(epoch from l.issued))
      and $4 <= floor(extract(epoch from clock_timestamp()))
      and l.started=pg_postmaster_start_time()
      and clock_timestamp() >= l.issued and clock_timestamp() < l.issued+interval '15 minutes'
      for share;
    if not found then return '{"status":403}'; end if;
    result := gop_stage.request(batch,actor,'read','{}');
    if result->>'status' = '200' then
        return jsonb_build_object('status',200,'tier',result->'entitlement'->'tier');
    end if;
    return jsonb_build_object('status',result->'status');
end $$;
revoke all on function gop_stage.private_access(uuid,text,uuid,bigint) from public;
grant usage on schema gop_stage to gop_route_reader;
grant execute on function gop_stage.private_access(uuid,text,uuid,bigint) to gop_route_reader;
-- The trusted session writer can end this lease but cannot issue one.
-- An old sign-out retry must never end a later enrollment.
create function gop_stage.private_withdraw(batch uuid, actor text, enrollment uuid, issued_s bigint)
returns boolean language plpgsql security definer set search_path=pg_catalog as $withdraw$
begin
    delete from gop_stage.private_lease l
    where l.batch=$1 and l.actor=$2 and l.enrollment=$3
      and l.started=pg_postmaster_start_time()
      and $4 > floor(extract(epoch from l.issued))
      and $4 <= floor(extract(epoch from clock_timestamp()));
    return found;
end $withdraw$;
revoke all on function gop_stage.private_withdraw(uuid,text,uuid,bigint) from public;
grant execute on function gop_stage.private_withdraw(uuid,text,uuid,bigint) to gop_worker11;
commit;
