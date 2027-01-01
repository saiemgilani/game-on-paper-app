-- Run as the isolated schema owner. A failure aborts the entire fixture.
do $test$
declare
    batch uuid:=gen_random_uuid();
    actor text:='fixture-'||replace(gen_random_uuid()::text,'-','');
    source_id text:='card:'||actor||':'||repeat('a',32);
    purchase jsonb:=jsonb_build_object('source',source_id,'product','pro',
        'revision',1,'expires',2208988800,'canceled',false);
    item jsonb:=purchase||jsonb_build_object('subject',actor);
    manifest jsonb:=jsonb_build_array(item);
    job_id bigint;
    report jsonb;
begin
    if has_function_privilege('gop_worker11','gop_stage.enqueue(uuid,text,boolean,jsonb)','execute')
       or has_function_privilege('gop_billing11','gop_stage.observe(uuid,text,jsonb)','execute')
       or has_function_privilege('gop_billing11','gop_stage.reconcile_purchases(uuid,jsonb)','execute')
       or has_table_privilege('gop_billing11','gop_stage.billing_queue','select')
       then raise exception 'unexpected privileges'; end if;
    insert into gop_stage.runs values(batch,'active');
    insert into gop_stage.accounts(run,subject,day,used,grant_mode)
        values(batch,actor,current_date,0,true);
    job_id:=(gop_stage.enqueue(batch,actor,true,purchase)->>'job')::bigint;
    if job_id is null or (gop_stage.enqueue(batch,actor,true,purchase)->>'job')::bigint is distinct from job_id
        or gop_stage.enqueue(batch,actor,true,purchase||'{"product":"plus"}')->>'status' is distinct from '409'
        then raise exception 'pending identity'; end if;
    begin
        update gop_stage.runs set phase='frozen' where id=batch;
        raise exception 'freeze accepted';
    exception when raise_exception then
        if sqlerrm<>'drain billing before freeze' then raise; end if;
    end;
    report:=gop_stage.reconcile_purchases(batch,manifest);
    if report is distinct from '{"pending":1,"missing":1,"unexpected":0,"changed":0}'::jsonb
        then raise exception 'missing purchase'; end if;
    begin
        perform gop_stage.dispatch(batch);
        raise sqlstate 'P8888';
    exception when sqlstate 'P8888' then null;
    end;
    if exists(select from gop_stage.grants where run=batch)
        or gop_stage.dispatch(batch)->>'status' is distinct from '201'
        then raise exception 'interrupted apply'; end if;
    if gop_stage.enqueue(batch,actor,true,purchase)->>'duplicate' is distinct from 'true'
        or gop_stage.dispatch(batch) is not null then raise exception 'replay'; end if;
    if gop_stage.reconcile_purchases(batch,manifest) is distinct from
        '{"pending":0,"missing":0,"unexpected":0,"changed":0}'::jsonb
        then raise exception 'exact match'; end if;
    if gop_stage.reconcile_purchases(batch,jsonb_build_array(item||'{"product":"plus"}'))->>'changed'
        is distinct from '1' then raise exception 'wrong product'; end if;
    if gop_stage.reconcile_purchases(batch,'[{"source":"absent"}]')->>'unexpected'
        is distinct from '1' then raise exception 'unexpected grant'; end if;
    perform gop_stage.enqueue(batch,actor,true,purchase||'{"revision":2,"canceled":true}');
    if gop_stage.request(batch,actor,'export','{}')->>'status' is distinct from '503'
        then raise exception 'pending cancellation'; end if;
    perform gop_stage.dispatch(batch);
    if gop_stage.request(batch,actor,'export','{}')->>'status' is distinct from '403'
        then raise exception 'canceled'; end if;
    if gop_stage.enqueue(batch,actor,true,purchase)->>'status' is distinct from '409'
        then raise exception 'superseded delivery'; end if;
    perform gop_stage.enqueue(batch,actor,true,purchase||'{"revision":3}');
    perform gop_stage.request(batch,actor,'erase','{}');
    if exists(select from gop_stage.billing_queue where run=batch) then raise exception 'erasure'; end if;
    delete from gop_stage.runs where id=batch;
end $test$;
