-- Run once as gop_migrate11 on an empty, dedicated staging schema.
begin;
revoke all on schema gop_stage from public;
create table gop_stage.runs (
    id uuid primary key,
    phase text not null check (phase in ('loading','active','frozen','returned')),
    -- Only handoff shares a family. Unrelated imports can reuse a fixture ID.
    family uuid not null default gen_random_uuid()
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

-- A grant belongs to one fixture, one purchase and one immutable scope.
-- Canceled rows retain a tombstone. A new purchase requires a fresh source.
alter table gop_stage.accounts add column grant_mode boolean not null default false;
alter table gop_stage.accounts add constraint distinct_grant_model
    check (not grant_mode or (entitlement is null and paid_until is null and views='{}'));
create table gop_stage.grants (
    run uuid,
    subject text,
    source text,
    product text not null,
    parent text,
    scope text,
    expires bigint not null check (expires between 1 and 253402300799),
    revision bigint not null check (revision between 1 and 9007199254740991),
    canceled boolean not null,
    primary key (run,subject,source),
    foreign key (run,subject) references gop_stage.accounts on delete cascade,
    foreign key (run,subject,parent) references gop_stage.grants deferrable initially deferred,
    check (source ~ ('^(card|invoice):'||subject||':[a-f0-9]{32}$')),
    check ((source like 'card:%' and product in ('plus','analyst','pro'))
        or (source like 'invoice:%' and product in ('program','agency','portal','dossier'))),
    check ((product in ('program','agency')) = (scope is not null)),
    check (scope is null or scope ~ '^Synthetic [A-Z]{1,12}$'),
    check ((product in ('portal','dossier')) = (parent is not null)),
    check (parent is null or parent<>source)
);

-- Resolve on each read and export. No archive, cache or previous winner supplies access.
create function gop_stage.effective(batch uuid, actor text, instant timestamptz)
returns jsonb language sql stable set search_path=pg_catalog as $$
    with live as (
        select * from gop_stage.grants where run=batch and subject=actor
          and not canceled and expires>extract(epoch from instant)
    ), winner as (
        select * from live where parent is null order by
          case product when 'plus' then 0 when 'analyst' then 1 when 'pro' then 2 else 3 end desc,
          expires desc,source collate "C" limit 1
    )
    -- Preserve independently paid Plus time behind a higher tier. As with
    -- the current store, never carry a canceled or expired fallback.
    select jsonb_strip_nulls(jsonb_build_object('tier',w.product,'expires',to_timestamp(w.expires),
        'plusExpires',case when w.product<>'plus' then
            (select to_timestamp(max(expires)) from live where product='plus') end,
        'team',w.scope,'addons',(select jsonb_agg(distinct product order by product)
            from live where parent=w.source))) from winner w
$$;

-- Only the dedicated billing role may submit a full synthetic purchase observation.
-- Lock order matches request and freeze. Revisions are scoped to a purchase.
create function gop_stage.observe(batch uuid, actor text, observation jsonb)
returns integer language plpgsql security definer set search_path=pg_catalog as $$
declare
    previous gop_stage.grants;
    item gop_stage.grants;
begin
    perform 1 from gop_stage.runs where id=batch and phase='active' for share;
    if not found then return 503; end if;
    perform 1 from gop_stage.accounts where run=batch and subject=actor
        and grant_mode and not erased for update;
    if not found then return 404; end if;
    if jsonb_typeof(observation) is distinct from 'object'
        or jsonb_typeof(observation->'canceled') is distinct from 'boolean'
        or jsonb_typeof(observation->'expires') is distinct from 'number'
        or jsonb_typeof(observation->'revision') is distinct from 'number'
        or observation - array['source','product','scope','parent','expires','revision','canceled'] <> '{}'
        then return 400; end if;
    item:=jsonb_populate_record(null::gop_stage.grants,observation);
    item.run:=batch;
    item.subject:=actor;
    if item.parent is not null and not exists (select from gop_stage.grants
        where run=batch and subject=actor and source=item.parent
            and product in ('analyst','pro','program','agency')) then return 400; end if;
    select * into previous from gop_stage.grants
        where run=batch and subject=actor and source=item.source;
    if found then
        if previous is not distinct from item then return 200; end if;
        if previous.canceled or item.revision<=previous.revision
            or (previous.product,previous.scope,previous.parent) is distinct from
               (item.product,item.scope,item.parent) then return 409; end if;
    end if;
    insert into gop_stage.grants select item.*
    on conflict (run,subject,source) do update set revision=excluded.revision,
        expires=excluded.expires,canceled=excluded.canceled;
    update gop_stage.accounts set version=version+1 where run=batch and subject=actor;
    return 201;
exception when data_exception or check_violation or not_null_violation then return 400;
end $$;

-- Fail the entire import if even one expected grant cannot be installed.
create function gop_stage.import_grant(batch uuid, actor text, observation jsonb)
returns void language plpgsql set search_path=pg_catalog as $$
begin
    if gop_stage.observe(batch,actor,observation) is distinct from 201
        then raise exception 'invalid grant import'; end if;
end $$;

-- Operator-only rollback into a fresh grant-aware run on the same database.
-- Returned copies remain fenced. Only erasure propagates to their records.
create function gop_stage.handoff(origin uuid, destination uuid, actors text[])
returns void language plpgsql set search_path=pg_catalog as $$
begin
    perform 1 from gop_stage.runs where id=origin and phase='frozen' for update;
    if not found or coalesce(cardinality(actors),0)=0 or
       (select array_agg(subject order by subject) from gop_stage.accounts where run=origin)
        is distinct from (select array_agg(a order by a) from unnest(actors) as a)
       or exists(select from gop_stage.accounts where run=origin and not grant_mode)
        then raise exception 'invalid frozen grant manifest'; end if;
    insert into gop_stage.runs(id,phase,family)
        select destination,'loading',family from gop_stage.runs where id=origin;
    insert into gop_stage.accounts(run,subject,version,profile,ended,erased,day,used,grant_mode)
        select destination,subject,version,profile,ended,erased,day,used,true
        from gop_stage.accounts where run=origin;
    insert into gop_stage.grants(run,subject,source,product,parent,scope,expires,revision,canceled)
        select destination,subject,source,product,parent,scope,expires,revision,canceled
        from gop_stage.grants where run=origin;
    if exists(select to_jsonb(a)-'run' from gop_stage.accounts a where run=origin
              except select to_jsonb(a)-'run' from gop_stage.accounts a where run=destination)
       or exists(select to_jsonb(g)-'run' from gop_stage.grants g where run=origin
              except select to_jsonb(g)-'run' from gop_stage.grants g where run=destination)
        then raise exception 'grant copy mismatch'; end if;
    update gop_stage.runs set phase='returned' where id=origin;
    update gop_stage.runs set phase='active' where id=destination;
end $$;

-- The shared lock lasts through each request transaction. Freezing takes the
-- conflicting lock and therefore waits for writes already in flight.
create function gop_stage.request(batch uuid, actor text, op text, args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
    a gop_stage.accounts;
    today date;
    copies uuid[];
begin
    perform 1 from gop_stage.runs where id=batch and phase='active' for share;
    if not found then return '{"status":503}'; end if;
    select * into a from gop_stage.accounts where run=batch and subject=actor for update;
    if not found or a.erased then return '{"status":404}'; end if;
    today := (clock_timestamp() at time zone 'UTC')::date;
    if a.grant_mode then
        a.entitlement:=gop_stage.effective(batch,actor,clock_timestamp());
        a.paid_until:=(a.entitlement->>'expires')::timestamptz;
    end if;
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
        -- The active run lock prevents a handoff during this transaction.
        -- Scrub the same subject in every returned copy, never by subject alone.
        select array_agg(r.id) into copies from gop_stage.runs r
        where r.family=(select family from gop_stage.runs where id=batch)
          and (r.id=batch or r.phase='returned');
        delete from gop_stage.grants where run=any(copies) and subject=actor;
        delete from gop_stage.events where run=any(copies) and subject=actor;
        update gop_stage.accounts set profile='{}',entitlement=null,views='{}',used=0,
            paid_until=null,watermark=0,ended=true,erased=true,version=version+1
            where run=any(copies) and subject=actor;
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
    if a.grant_mode then return '{"status":409}'; end if;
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
grant execute on function gop_stage.observe(uuid,text,jsonb) to gop_billing11;
grant execute on function gop_stage.sync(uuid,text,jsonb) to gop_billing11;
commit;
