-- Install once after schema.sql on the dedicated synthetic database.
begin;
create table gop_stage.billing_queue (
    job bigint generated always as identity primary key,
    run uuid not null,
    subject text not null,
    purchase boolean not null,
    delivery text not null,
    body jsonb not null,
    queued_at timestamptz not null default clock_timestamp(),
    result jsonb,
    foreign key (run,subject) references gop_stage.accounts on delete cascade
);
-- Invalid observations cannot reserve the identity of a later corrected grant.
create unique index accepted_delivery on gop_stage.billing_queue(run,delivery)
    where result is null or result->>'status' in ('200','201');
create index pending_billing on gop_stage.billing_queue(run,subject,job) where result is null;

-- Enqueue and dispatch deliberately use different transactions. Store normalized
-- synthetic facts only. No request headers, cookies or provider credentials.
create function gop_stage.enqueue(batch uuid, actor text, independent boolean, payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
    a gop_stage.accounts;
    prior gop_stage.billing_queue;
    token text;
begin
    perform 1 from gop_stage.runs where id=batch and phase='active' for share;
    if not found then return '{"status":503}'; end if;
    select * into a from gop_stage.accounts where run=batch and subject=actor for update;
    if not found or a.erased then return '{"status":404}'; end if;
    if independent is distinct from a.grant_mode then return '{"status":409}'; end if;
    if jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>32768
        then return '{"status":400}'; end if;
    if independent then
        if coalesce(payload->>'source','') !~ ('^(card|invoice):'||actor||':[a-f0-9]{32}$')
           or jsonb_typeof(payload->'revision') is distinct from 'number'
           or coalesce(payload->>'revision','') !~ '^[1-9][0-9]{0,15}$'
           or jsonb_typeof(payload->'canceled') is distinct from 'boolean'
           or payload-array['source','product','scope','parent','expires','revision','canceled'] <> '{}'
           then return '{"status":400}'; end if;
        token:=(payload->>'source')||':'||(payload->>'revision');
    else
        token:=payload->>'event';
        if coalesce(token,'') !~ '^evt_fixture_[0-9a-f]{32}$'
           or payload-array['event','issued','ended','version','entitlement','views'] <> '{}'
           then return '{"status":400}'; end if;
    end if;
    insert into gop_stage.billing_queue(run,subject,purchase,delivery,body)
        values(batch,actor,independent,token,payload) on conflict do nothing
        returning * into prior;
    if not found then
        select * into strict prior from gop_stage.billing_queue where run=batch and delivery=token
            and (result is null or result->>'status' in ('200','201'));
        if prior.subject<>actor or prior.purchase<>independent
           or (independent and prior.body<>payload)
           or (not independent and prior.body-'version'<>payload-'version')
           then return '{"status":409}'; end if;
        if prior.result is not null then
            -- Historical acceptance must not acknowledge a superseded grant as current.
            if independent and not exists(select from gop_stage.grants
                where run=batch and subject=actor and source=payload->>'source'
                and revision=(payload->>'revision')::bigint)
                then return '{"status":409}'; end if;
            return '{"status":200,"duplicate":true}';
        end if;
    end if;
    return jsonb_build_object('job',prior.job::text);
end $$;

-- Two transaction-scoped slots shared by all dispatchers. Rollback, including
-- a lost connection, releases the slot and keeps the delivery pending.
create function gop_stage.dispatch(batch uuid, wanted bigint default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
    q gop_stage.billing_queue;
    verdict jsonb;
begin
    perform 1 from gop_stage.runs where id=batch and phase='active' for share;
    if not found then return '{"status":503}'; end if;
    if not pg_try_advisory_xact_lock(16101,1) and not pg_try_advisory_xact_lock(16101,2)
        then return '{"status":503}'; end if;
    select j.* into q from gop_stage.billing_queue j
        join gop_stage.accounts a on a.run=j.run and a.subject=j.subject
        where j.run=batch and j.result is null and (wanted is null or j.job=wanted)
          and not exists(select from gop_stage.billing_queue p where p.run=batch
            and p.subject=j.subject and p.result is null and p.job<j.job)
        order by job for update of a skip locked limit 1;
    if found then
        select * into q from gop_stage.billing_queue where job=q.job and result is null for update;
    end if;
    if not found then
        if wanted is null then return null; end if;
        select result into verdict from gop_stage.billing_queue where run=batch and job=wanted;
        return coalesce(verdict,'{"status":503}'::jsonb);
    end if;
    begin
        if q.purchase then
            verdict:=jsonb_build_object('status',gop_stage.observe(batch,q.subject,q.body));
        else
            verdict:=gop_stage.sync(batch,q.subject,q.body);
        end if;
    exception when data_exception or check_violation or not_null_violation then
        verdict:='{"status":400}';
    end;
    if verdict->>'status'='503' then return verdict; end if;
    update gop_stage.billing_queue set result=verdict where job=q.job;
    return verdict;
end $$;

-- Freeze serializes with admission. Never strand pending purchases in a retired run.
create function gop_stage.fence_queue() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
    if new.phase<>'active' and exists(select from gop_stage.billing_queue
        where run=new.id and result is null) then raise exception 'drain billing before freeze'; end if;
    return new;
end $$;
create trigger protect_handoff before update of phase on gop_stage.runs
    for each row execute function gop_stage.fence_queue();

create function gop_stage.clear_queue() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
    delete from gop_stage.billing_queue where run=new.run and subject=new.subject;
    return new;
end $$;
create trigger purge_deliveries after update of erased on gop_stage.accounts
    for each row when (new.erased) execute function gop_stage.clear_queue();

-- Serialize with enqueue before deciding whether to expose or spend paid access.
alter function gop_stage.request(uuid,text,text,jsonb) rename to account_request;
create function gop_stage.request(batch uuid,actor text,op text,args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
begin
    perform 1 from gop_stage.runs where id=batch and phase='active' for share;
    if not found then return '{"status":503}'; end if;
    perform 1 from gop_stage.accounts where run=batch and subject=actor for update;
    if op in ('read','export') and exists(select from gop_stage.billing_queue
        where run=batch and subject=actor and result is null and
        (not purchase or body->'canceled'='true')) then return '{"status":503}'; end if;
    return gop_stage.account_request(batch,actor,op,args);
end $$;

-- Operator only. Supply a complete, independently generated purchase snapshot.
-- Compare both directions at one snapshot without changing any entitlement.
create function gop_stage.reconcile_purchases(batch uuid, expected jsonb)
returns jsonb language plpgsql stable set search_path=pg_catalog as $$
declare report jsonb;
begin
    perform 1 from gop_stage.runs where id=batch and phase in ('active','frozen');
    if not found then raise exception 'unknown run'; end if;
    if jsonb_typeof(expected) is distinct from 'array' or jsonb_array_length(expected)=0
       or jsonb_array_length(expected)<>(select count(distinct x->>'source')
            from jsonb_array_elements(expected) x)
       then raise exception 'incomplete or duplicate purchase manifest'; end if;
    with journal as (
        select x->>'source' as id,x as row from jsonb_array_elements(expected) x
    ), stored as (
        select source as id,jsonb_strip_nulls(to_jsonb(g)-'run') as row
          from gop_stage.grants g where run=batch
        union all
        select 'legacy:'||subject,jsonb_build_object('source','legacy:'||subject,
               'subject',subject,'entitlement',entitlement,'issued',watermark,'ended',ended)
          from gop_stage.accounts where run=batch and not grant_mode and not erased
    )
    select jsonb_build_object(
        'missing',count(*) filter(where s.id is null),
        'unexpected',count(*) filter(where j.id is null),
        'changed',count(*) filter(where s.id is not null and j.id is not null and s.row<>j.row),
        'pending',(select count(*) from gop_stage.billing_queue where run=batch and result is null)
    ) into report from journal j full join stored s using(id);
    return report;
end $$;

revoke all on gop_stage.billing_queue from public,gop_worker11,gop_billing11;
revoke execute on function gop_stage.account_request(uuid,text,text,jsonb) from gop_worker11;
revoke execute on function gop_stage.observe(uuid,text,jsonb),gop_stage.sync(uuid,text,jsonb) from gop_billing11;
revoke execute on all functions in schema gop_stage from public;
grant execute on function gop_stage.request(uuid,text,text,jsonb) to gop_worker11;
grant execute on function gop_stage.enqueue(uuid,text,boolean,jsonb),gop_stage.dispatch(uuid,bigint) to gop_billing11;
commit;
