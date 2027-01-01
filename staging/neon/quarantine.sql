-- Load only inside an offline restore session. No persistent permissions.
create function pg_temp.quarantine_gop(expected_run uuid, deleted text[])
returns integer language plpgsql set search_path=pg_catalog as $$
declare retained integer;
begin
    if current_database() <> 'synthetic_rollback' or inet_server_addr() is not null
        or current_setting('listen_addresses') <> ''
        or expected_run is null or deleted is null
        or exists (select from unnest(deleted) as d where d is null
                   or d !~ '^fixture-[a-f0-9]{32}$')
        or exists (select from pg_roles where rolcanlogin and rolname in
                   ('gop_worker11','gop_billing11','gop_migrate11'))
        then raise exception 'offline synthetic restore required'; end if;
    lock table gop_stage.runs, gop_stage.accounts, gop_stage.events in access exclusive mode;
    if (select count(*) from gop_stage.runs) <> 1 or not exists
        (select from gop_stage.runs where id=expected_run and phase in ('active','frozen'))
        then raise exception 'wrong backup run'; end if;
    if to_regclass('gop_stage.billing_queue') is not null then
        delete from gop_stage.billing_queue;
    end if;
    update gop_stage.runs set phase='frozen' where id=expected_run;
    -- A stale grant or billing replay must never reactivate a restored actor.
    -- Earlier single-subscription archives predate the independent grants table.
    if to_regclass('gop_stage.grants') is not null then
        lock table gop_stage.grants in access exclusive mode;
        delete from gop_stage.grants;
    end if;
    update gop_stage.accounts set entitlement=null,paid_until=null,views='{}',ended=true;
    delete from gop_stage.events where subject=any(deleted);
    update gop_stage.accounts set erased=true,profile='{}',used=0,watermark=0
        where subject=any(deleted);
    select count(*) into retained from gop_stage.accounts where not erased;
    return retained;
end $$;
