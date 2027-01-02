-- Apply only to a new isolated trial, after private-access.sql.
begin;
do $guard$
begin
    if current_database() not in ('gop_worker_trial','gop_synthetic_ha')
        or not exists (select from pg_roles where rolname='gop_session11' and rolcanlogin
            and not (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
        or exists (select from pg_auth_members where member='gop_session11'::regrole)
        or exists (select from pg_class c where c.relnamespace='gop_stage'::regnamespace and c.relkind in ('r','p','v')
            and has_table_privilege('gop_session11',c.oid,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))
        or exists (select from pg_proc p where p.pronamespace='gop_stage'::regnamespace
            and has_function_privilege('gop_session11',p.oid,'EXECUTE'))
        then raise exception 'Isolated session role required';
    end if;
end $guard$;

-- Only a server-issued enrollment may authorize an account operation. The
-- application can end its lease but cannot grant or replace one. Keep the
-- run, account and lease locked until the authorized operation commits.
create function gop_stage.session_request(batch uuid, actor text, enrollment uuid,
    issued_s bigint, op text, args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $body$
declare
    outcome text;
begin
    if op is null or op not in ('read','rename','export','erase','signout')
        or jsonb_typeof(args) is distinct from 'object'
        or (op <> 'rename' and args <> '{}')
        or (op = 'rename' and (args - 'name' <> '{}' or jsonb_typeof(args->'name') is distinct from 'string'
            or args->>'name' !~ '^Synthetic [A-Z]{1,8}$'))
        then return '{"status":400}'; end if;
    if op = 'signout' then
        perform 1 from gop_stage.runs where id=batch and phase='active' for share;
        if not found then return '{"status":503}'; end if;
        perform 1 from gop_stage.accounts where run=batch and subject=actor and not erased for update;
        if not found then return '{"status":403}'; end if;
        outcome := gop_stage.private_signout($1,$2,$3,$4);
        if outcome in ('ended','replayed') then return '{"status":200}'; end if;
        return '{"status":403}';
    end if;
    if not gop_stage.lock_private_session($1,$2,$3,$4) then return '{"status":403}'; end if;
    return gop_stage.request(batch,actor,op,args);
end $body$;
revoke all on function gop_stage.session_request(uuid,text,uuid,bigint,text,jsonb) from public;
grant usage on schema gop_stage to gop_session11;
grant execute on function gop_stage.session_request(uuid,text,uuid,bigint,text,jsonb) to gop_session11;
commit;
