begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_temp;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as signature from pg_proc p join pg_depend d on d.objid=p.oid join pg_extension e on e.oid=d.refobjid where e.extname='pgtap' and d.deptype='e' loop
    execute format('grant execute on function %s to authenticated, anon',f.signature);
  end loop;
end $$;
grant usage on schema extensions to authenticated,anon;
select no_plan();
insert into auth.users(id,email,email_confirmed_at,is_anonymous) values
 ('00000000-0000-0000-0000-000000000001','owner@example.test',now(),false),
 ('00000000-0000-0000-0000-000000000003','outsider@example.test',now(),false);
create temporary table fixture(key text primary key,value jsonb);
grant all on fixture to authenticated,anon;
create function pg_temp.reserve() returns uuid language sql as $$ select (value->>'reserve_id')::uuid from fixture where key='reserve' $$;
grant execute on function pg_temp.reserve() to authenticated;
-- Message of the error raised by a statement (the stable refusal code).
create function pg_temp.code(q text) returns text language plpgsql as $$
begin execute q; return null; exception when others then return sqlerrm; end $$;
grant execute on function pg_temp.code(text) to authenticated;

select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname like 'act\_%' and not p.prosecdef),0::bigint,'Every action function is security definer');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname like 'act\_%' and pg_get_function_identity_arguments(p.oid) <> 'p_reserve reserves, p_request uuid, p_payload jsonb'),0::bigint,'Every action has the dispatcher signature');
select ok(not has_function_privilege('authenticated','private.act_stock(public.reserves,uuid,jsonb)','EXECUTE'),'Action functions are not callable by clients');
select ok(not has_function_privilege('authenticated','private.apply_stock_delta(uuid,uuid,integer)','EXECUTE'),'Stock writer is not callable by clients');
select ok(not has_function_privilege('anon','public.get_reserve_revision(uuid)','EXECUTE'),'Anonymous cannot poll a revision');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
insert into fixture values ('reserve',public.create_reserve(gen_random_uuid(),'Codes'));
select is(public.get_reserve_revision(pg_temp.reserve()),0::bigint,'Member polls the revision');

insert into fixture values ('created',public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'create_product','{"id":"00000000-0000-0000-0000-000000000101","name":"Lentilles","barcode":"1234567890128","minimum":2}'));
select is((select value->>'revision' from fixture where key='created'),'1','Receipt carries the new revision');
select is((select jsonb_array_length(value->'changes'->'products') from fixture where key='created'),1,'Receipt carries the created product');
select is((select value->'changes'->'products'->0->>'quantity' from fixture where key='created'),'0','Changed product row includes its stock');
select is((select value->'changes'->'products'->0->>'stock_version' from fixture where key='created'),'1','Changed product row includes its stock version');

insert into fixture values ('item',public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'add_shopping','{"product_id":"00000000-0000-0000-0000-000000000101","quantity":3}'));
insert into fixture values ('scan',public.mutate_reserve('20000000-0000-0000-0000-000000000001',pg_temp.reserve(),'scan','{"product_id":"00000000-0000-0000-0000-000000000101","delta":1}'));
select is((select value->'changes'->'shopping'->0->>'quantity' from fixture where key='scan'),'2','Scan receipt carries the linked shopping row it reduced');
select is((select value->'changes'->'products'->0->>'quantity' from fixture where key='scan'),'1','Scan receipt carries the new stock');
select is(
  (select value->'changes'->'products' from fixture where key='scan'),
  (select jsonb_agg(p) from jsonb_array_elements(public.get_reserve_snapshot(pg_temp.reserve())->'products') p),
  'Receipt rows are the same projection as the snapshot rows');

select is(public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'adjust_scan','{"scan_id":"20000000-0000-0000-0000-000000000001","expected_version":1,"quantity":1}')->>'revision','3','Unchanged correction keeps the revision');
select is(public.get_reserve_revision(pg_temp.reserve()),3::bigint,'No revision written for an unchanged correction');

insert into fixture values ('deleted',public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'delete_product','{"product_id":"00000000-0000-0000-0000-000000000101"}'));
select is((select value->'changes'->'removed'->'products'->>0 from fixture where key='deleted'),'00000000-0000-0000-0000-000000000101','Deletion receipt lists the removed product');
select is((select value->'changes'->'shopping'->0->>'product_id' from fixture where key='deleted'),null,'Deletion receipt carries the detached shopping row');

-- Stable refusal codes (SQLSTATE stays the classifier).
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000999","delta":1}')$$),'product_not_found','product_not_found');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'delete_shopping','{"shopping_id":"00000000-0000-0000-0000-000000000999"}')$$),'shopping_not_found','shopping_not_found');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'nope','{}')$$),'unknown_action','unknown_action');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock(x); select 1; --','{}')$$),'unknown_action','Action names cannot inject SQL');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'correct_scan','{}')$$),'unknown_action','Internal helpers are not actions');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'update_product','{"product_id":"00000000-0000-0000-0000-000000000102","photo_path":"x/y/z.jpg"}')$$),'invalid_payload','Photo references are written only by the photo action');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000999","delta":1,"x":1}')$$),'invalid_payload','invalid_payload');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'add_shopping','{"name":"x","quantity":0}')$$),'invalid_quantity','invalid_quantity');
select is(pg_temp.code($$select public.mutate_reserve(null,pg_temp.reserve(),'add_shopping','{"name":"x","quantity":1}')$$),'idempotency_key_required','idempotency_key_required');
insert into fixture values ('p2',public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'create_product','{"id":"00000000-0000-0000-0000-000000000102","name":"Riz","barcode":"5449000000996"}'));
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'create_product','{"name":"Doublon","barcode":"5449000000996"}')$$),'barcode_taken','barcode_taken');
select throws_ok($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'create_product','{"name":"Doublon","barcode":"5449000000996"}')$$,'23505',null,'barcode_taken keeps SQLSTATE 23505');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'create_product','{"name":"   "}')$$),'invalid_field','invalid_field');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000102","delta":-1}')$$),'stock_insufficient','stock_insufficient');
select throws_ok($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000102","delta":-1}')$$,'23514',null,'stock_insufficient keeps SQLSTATE 23514');
select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000102","delta":9999}');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000102","delta":1}')$$),'stock_limit','stock_limit');
select is(pg_temp.code($$select public.mutate_reserve('30000000-0000-0000-0000-000000000001',pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000102","delta":-1}')$$),null,'Valid movement');
select is(pg_temp.code($$select public.mutate_reserve('30000000-0000-0000-0000-000000000001',pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000102","delta":-2}')$$),'idempotency_key_reused','idempotency_key_reused');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'undo_scan','{"scan_id":"20000000-0000-0000-0000-000000000009","expected_version":1}')$$),'scan_forbidden','scan_forbidden');
select ok(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'undo_scan','{"scan_id":"20000000-0000-0000-0000-000000000001","expected_version":1}')$$)::jsonb->>'message' = 'scan_stale','scan_stale travels as JSON code 40001');
reset role;

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000003","role":"authenticated"}';
set local role authenticated;
select is(public.get_reserve_revision(pg_temp.reserve()),null::bigint,'Outsider polls nothing');
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock','{"product_id":"00000000-0000-0000-0000-000000000102","delta":1}')$$),'reserve_forbidden','reserve_forbidden');
reset role;
set local request.jwt.claims = '{}';
set local role authenticated;
select is(pg_temp.code($$select public.mutate_reserve(gen_random_uuid(),pg_temp.reserve(),'stock','{}')$$),'auth_required','auth_required');
reset role;

select * from finish();
rollback;
