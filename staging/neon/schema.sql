-- Run once as gop_migrate11 on an empty, dedicated staging schema.
begin;
revoke all on schema gop_stage from public;
create table gop_stage.runs (
    id uuid primary key,
    phase text not null check (phase in ('loading','active','frozen','returned'))
);

create table gop_stage.accounts (
    run uuid references gop_stage.runs on delete cascade,
    subject text check (subject ~ '^fixture-[0-9a-f]{32}$'),
    primary key (run,subject),
    version integer not null default 0,
    profile jsonb not null default '{}',
    entitlement jsonb,
    views jsonb not null default '{}',
    paid_until timestamptz,
    watermark bigint not null default 0,
    ended boolean not null default false,
    erased boolean not null default false,
    day date not null,
    used integer not null check (used between 0 and 100),
    check (not erased or (profile='{}' and views='{}' and entitlement is null
        and paid_until is null and used=0))
);
create table gop_stage.events (
    run uuid,
    subject text,
    event text check (event ~ '^evt_fixture_[0-9a-f]{32}$'),
    primary key (run,event),
    foreign key (run,subject) references gop_stage.accounts on delete cascade
);

-- The shared lock lasts through each request transaction. Freezing takes the
-- conflicting lock and therefore waits for writes already in flight.
create function gop_stage.request(batch uuid, actor text, op text, args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
    a gop_stage.accounts;
    today date;
begin
    perform 1 from gop_stage.runs where id=batch and phase='active' for share;
    if not found then return '{"status":503}'; end if;
    select * into a from gop_stage.accounts where run=batch and subject=actor for update;
    if not found or a.erased then return '{"status":404}'; end if;
    today := (clock_timestamp() at time zone 'UTC')::date;
    if op='read' then
        return jsonb_build_object('status',200,'version',a.version,'profile',a.profile,
            'entitlement',case when a.paid_until>clock_timestamp() then a.entitlement end,
            'views',a.views,'used',case when a.day=today then a.used else 0 end);
    elsif op='export' then
        if a.paid_until is null or a.paid_until<=clock_timestamp() or a.entitlement is null
            then return '{"status":403}'; end if;
        if a.day=today and a.used>=100 then return '{"status":429}'; end if;
        update gop_stage.accounts set used=case when day=today then used+1 else 1 end,
            day=today where run=batch and subject=actor;
    elsif op='rename' then
        if args->>'name' is null or length(args->>'name')>64 then return '{"status":400}'; end if;
        update gop_stage.accounts set profile=jsonb_set(profile,'{name}',args->'name'),
            version=version+1 where run=batch and subject=actor;
    elsif op='erase' then
        delete from gop_stage.events where run=batch and subject=actor;
        update gop_stage.accounts set profile='{}',entitlement=null,views='{}',used=0,
            paid_until=null,watermark=0,ended=true,erased=true,version=version+1
            where run=batch and subject=actor;
    else
        return '{"status":400}';
    end if;
    return '{"status":200}';
end $$;

-- Only the synthetic subscription consumer can change paid access. Tenant
-- ownership, event ordering and the version read by the reducer are checked
-- again under lock. A canceled subscription cannot be revived.
create function gop_stage.sync(batch uuid, actor text, args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
    a gop_stage.accounts;
    issued bigint := (args->>'issued')::bigint;
    sub text := 'sub_'||replace(actor,'-','_');
    plan text := args->'views'->sub->>'plan';
    ending boolean := (args->>'ended')::boolean;
    grant_row jsonb := nullif(args->'entitlement','null'::jsonb);
begin
    perform 1 from gop_stage.runs where id=batch and phase='active' for share;
    if not found then return '{"status":503}'; end if;
    select * into a from gop_stage.accounts where run=batch and subject=actor for update;
    if not found or a.erased then return '{"status":404}'; end if;
    if exists(select 1 from gop_stage.events where run=batch and event=args->>'event')
        then return '{"status":200,"duplicate":true}'; end if;
    if a.ended or issued is null or issued<=a.watermark or ending is null
        or a.version is distinct from (args->>'version')::integer
        then return '{"status":409}'; end if;
    -- A single paid_until cannot safely represent two independent contracts.
    if jsonb_typeof(args->'views') is distinct from 'object' then return '{"status":400}'; end if;
    if (args->'views') - sub <> '{}'::jsonb
        or args->'views'->sub->>'customer' is distinct from 'cus_'||replace(actor,'-','_')
        or plan is null or plan !~ '^gop_(plus|analyst|pro)_(annual|monthly)$'
        or (ending and grant_row is not null)
        or (grant_row is not null and (grant_row->>'sub' is distinct from sub
            or grant_row->>'tier' is distinct from split_part(plan,'_',2)
            or grant_row ?| array['plusSub','plusExpires','team','contract','addons']
            or grant_row->>'expires' is null))
        then return '{"status":400}'; end if;
    insert into gop_stage.events values(batch,actor,args->>'event');
    update gop_stage.accounts set views=args->'views',entitlement=grant_row,
        paid_until=(grant_row->>'expires')::timestamptz,watermark=issued,
        ended=ending,version=version+1 where run=batch and subject=actor;
    return '{"status":200}';
end $$;

revoke all on all functions in schema gop_stage from public;
revoke all on all tables in schema gop_stage from public,gop_worker11,gop_billing11;
grant usage on schema gop_stage to gop_worker11,gop_billing11;
grant execute on function gop_stage.request(uuid,text,text,jsonb) to gop_worker11;
grant execute on function gop_stage.sync(uuid,text,jsonb) to gop_billing11;
commit;
