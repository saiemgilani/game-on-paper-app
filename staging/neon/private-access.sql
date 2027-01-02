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
create function gop_stage.lock_private_session(batch uuid, actor text, enrollment uuid, issued_s bigint)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
begin
    -- Erasure locks the account before retiring its lease. Take locks in
    -- that same order and recheck the lease after any wait.
    if not exists(select from gop_stage.private_lease l
        where l.batch=$1 and l.actor=$2 and l.enrollment=$3)
        then return false; end if;
    perform 1 from gop_stage.runs where id=$1 for share;
    perform 1 from gop_stage.accounts where run=$1 and subject=$2 for update;
    perform 1 from gop_stage.private_lease l
    where l.batch=$1 and l.actor=$2 and l.enrollment=$3
      -- Cookie time is in seconds. Never admit a cookie from the grant
      -- second or earlier, even after a restore with stale session caches.
      and $4 > floor(extract(epoch from l.issued))
      and $4 <= floor(extract(epoch from clock_timestamp()))
      and l.started=pg_postmaster_start_time()
      and clock_timestamp() >= l.issued and clock_timestamp() < l.issued+interval '15 minutes'
      for share;
    if not found then return false; end if;
    return true;
end $$;
revoke all on function gop_stage.lock_private_session(uuid,text,uuid,bigint) from public;

create function gop_stage.private_access(batch uuid, actor text, enrollment uuid, issued_s bigint)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
    result jsonb;
begin
    if not gop_stage.lock_private_session($1,$2,$3,$4) then return '{"status":403}'; end if;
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
      and clock_timestamp() < l.issued+interval '15 minutes'
      and $4 > floor(extract(epoch from l.issued))
      and $4 <= floor(extract(epoch from clock_timestamp()));
    return found;
end $withdraw$;
revoke all on function gop_stage.private_withdraw(uuid,text,uuid,bigint) from public;
grant execute on function gop_stage.private_withdraw(uuid,text,uuid,bigint) to gop_worker11;
-- Record the outcome atomically with withdrawal. Only a retry of the
-- same profile action can recover a lost response, never after re-enrollment.
create table gop_stage.private_signouts (
    singleton boolean primary key default true check (singleton),
    enrollment uuid not null,
    batch uuid not null,
    actor text not null,
    issued_s bigint not null,
    started timestamptz not null default pg_postmaster_start_time(),
    ended timestamptz not null default clock_timestamp()
);
revoke all on gop_stage.private_signouts from public, gop_route_reader, gop_worker11;

-- The operator can issue only one lease. Retire its previous receipt
-- even if the new lease is subsequently withdrawn by another path.
create function gop_stage.clear_private_signout() returns trigger
language plpgsql security definer set search_path=pg_catalog as $clear$
begin
    delete from gop_stage.private_signouts;
    return new;
end $clear$;
revoke all on function gop_stage.clear_private_signout() from public;
create trigger clear_private_signout after insert or update on gop_stage.private_lease
    for each row execute function gop_stage.clear_private_signout();

create function gop_stage.private_signout(batch uuid, actor text, enrollment uuid, issued_s bigint)
returns text language plpgsql security definer set search_path=pg_catalog as $signout$
begin
    if gop_stage.private_withdraw($1,$2,$3,$4) then
        insert into gop_stage.private_signouts(enrollment,batch,actor,issued_s)
            values ($3,$1,$2,$4);
        return 'ended';
    end if;
    if not exists(select from gop_stage.private_lease)
       and exists(select from gop_stage.private_signouts s
          where s.enrollment=$3 and s.batch=$1 and s.actor=$2 and s.issued_s=$4
            and s.started=pg_postmaster_start_time()
            and clock_timestamp() between s.ended and s.ended+interval '15 minutes') then
        return 'replayed';
    end if;
    return 'denied';
end $signout$;
revoke all on function gop_stage.private_signout(uuid,text,uuid,bigint) from public;
grant execute on function gop_stage.private_signout(uuid,text,uuid,bigint) to gop_worker11;
-- Keep the erasure marker, never a usable lease or its retry receipt.
create function gop_stage.erase_private_access() returns trigger
language plpgsql set search_path=pg_catalog as $erase$
begin
    delete from gop_stage.private_lease where batch=new.run and actor=new.subject;
    delete from gop_stage.private_signouts where batch=new.run and actor=new.subject;
    return new;
end $erase$;
revoke all on function gop_stage.erase_private_access() from public;
create trigger erase_private_access after update of erased on gop_stage.accounts
    for each row when (new.erased) execute function gop_stage.erase_private_access();
commit;
