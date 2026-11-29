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
create function pg_temp.r() returns uuid language sql as $$ select (value->>'reserve_id')::uuid from fixture where key='reserve' $$;
create function pg_temp.code(q text) returns text language plpgsql as $$ begin execute q; return null; exception when others then return sqlerrm; end $$;
create function pg_temp.act(action text, payload jsonb, request uuid default gen_random_uuid()) returns jsonb language sql as $$ select public.mutate_reserve(request,pg_temp.r(),action,payload) $$;
create function pg_temp.stock(product text) returns integer language sql as $$ select quantity from public.product_stock where product_id = product::uuid $$;
create function pg_temp.mark(product text) returns public.shopping_marks language sql as $$ select * from public.shopping_marks where product_id = product::uuid $$;
grant execute on function pg_temp.r(), pg_temp.code(text), pg_temp.act(text,jsonb,uuid), pg_temp.stock(text), pg_temp.mark(text) to authenticated;
-- Product ids: lait (seuil 4, cible 6), pates (seuil 2, sans cible), riz (sans seuil).
create function pg_temp.lait() returns text language sql as $$ select '00000000-0000-0000-0000-000000000101' $$;
create function pg_temp.pates() returns text language sql as $$ select '00000000-0000-0000-0000-000000000102' $$;
create function pg_temp.riz() returns text language sql as $$ select '00000000-0000-0000-0000-000000000103' $$;
grant execute on function pg_temp.lait(), pg_temp.pates(), pg_temp.riz() to authenticated;

select ok(not has_table_privilege('authenticated','public.shopping_marks','INSERT'),'Marks are written only through actions');
select ok((select relrowsecurity from pg_class where oid='public.shopping_marks'::regclass),'RLS enabled on marks');
select ok(not exists(select 1 from information_schema.columns where table_schema='private' and table_name='scan_operations' and column_name like 'shopping_%'),'Scans no longer snapshot the shopping list');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
insert into fixture values ('reserve',public.create_reserve(gen_random_uuid(),'Liste'));
select lives_ok($$select pg_temp.act('create_product',jsonb_build_object('id',pg_temp.lait(),'name','Lait','minimum',4,'target',6,'initial_quantity',1))$$,'Product with threshold and target');
select lives_ok($$select pg_temp.act('create_product',jsonb_build_object('id',pg_temp.pates(),'name','Pâtes','minimum',2,'initial_quantity',1))$$,'Product with threshold only');
select lives_ok($$select pg_temp.act('create_product',jsonb_build_object('id',pg_temp.riz(),'name','Riz','initial_quantity',0))$$,'Product without threshold');
select is(pg_temp.code($$select pg_temp.act('create_product','{"name":"Cible seule","target":3}')$$),'invalid_field','A target needs a threshold');
select is(pg_temp.code($$select pg_temp.act('update_product',jsonb_build_object('product_id',pg_temp.lait(),'target',3))$$),'invalid_field','Target cannot be below the threshold');
select is((select public.get_reserve_snapshot(pg_temp.r())->'products'->0->>'target'),'6','Snapshot carries the target');
select is((select count(*) from public.shopping_items),0::bigint,'The automatic list is never written');

-- Correcting the automatic quantity stores an offset that follows the stock.
insert into fixture values ('corrected',pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.lait(),'quantity',8)));
select is((pg_temp.mark(pg_temp.lait())).quantity_offset,3,'Wanted 8 while the automatic quantity is 5: offset 3');
select is((select value->'changes'->'marks'->0->>'quantity_offset' from fixture where key='corrected'),'3','Receipt carries the mark');
select lives_ok($$select pg_temp.act('scan',jsonb_build_object('product_id',pg_temp.lait(),'delta',1))$$,'One package scanned');
select is((pg_temp.mark(pg_temp.lait())).quantity_offset,3,'Offset kept while still in alert (line now shows 4 + 3 = 7)');
select is(pg_temp.code($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.riz(),'checked',true))$$)::jsonb->>'message','not_in_alert','A product out of alert has no automatic line');

-- Adding by hand a product in alert acts on its line.
select lives_ok($$select pg_temp.act('add_shopping',jsonb_build_object('product_id',pg_temp.pates(),'quantity',2))$$,'Add pasta by hand while in alert');
select is((select count(*) from public.shopping_items where product_id = pg_temp.pates()::uuid),0::bigint,'No second line for a product in alert');
select is((pg_temp.mark(pg_temp.pates())).quantity_offset,2,'Hand addition corrects the automatic line');
select lives_ok($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.pates(),'dismissed',true))$$,'Dismiss pasta');
select ok((pg_temp.mark(pg_temp.pates())).dismissed,'Dismissed');
select lives_ok($$select pg_temp.act('add_shopping',jsonb_build_object('product_id',pg_temp.pates(),'quantity',3))$$,'Adding a dismissed product brings its line back');
select is(((pg_temp.mark(pg_temp.pates())).dismissed, (pg_temp.mark(pg_temp.pates())).quantity_offset),(false,2),'It comes back with exactly the added quantity (auto 1 + offset 2)');
select lives_ok($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.pates(),'dismissed',true))$$,'Dismiss again');
select lives_ok($$select pg_temp.act('stock',jsonb_build_object('product_id',pg_temp.pates(),'delta',-1))$$,'Stock goes further down');
select ok((pg_temp.mark(pg_temp.pates())).dismissed,'Still dismissed while the stock has not come back up');
insert into fixture values ('recovered',pg_temp.act('stock',jsonb_build_object('product_id',pg_temp.pates(),'delta',2)));
select is(pg_temp.mark(pg_temp.pates()),null::public.shopping_marks,'Back at the threshold: marks erased in the same transaction');
select is((select jsonb_array_length(value->'changes'->'marks') from fixture where key='recovered'),0,'Receipt says the product has no mark any more');
select lives_ok($$select pg_temp.act('stock',jsonb_build_object('product_id',pg_temp.pates(),'delta',-1))$$,'Back in alert');
select is(pg_temp.mark(pg_temp.pates()),null::public.shopping_marks,'A new alert starts with a fresh line, not dismissed');

-- A manual linked item for a product out of alert stays manual and wins later.
select lives_ok($$select pg_temp.act('add_shopping',jsonb_build_object('product_id',pg_temp.riz(),'quantity',6))$$,'Rice added ahead (no threshold)');
select is((select quantity from public.shopping_items where product_id = pg_temp.riz()::uuid),6,'Normal manual line');
select lives_ok($$select pg_temp.act('update_product',jsonb_build_object('product_id',pg_temp.riz(),'minimum',2))$$,'Rice gets a threshold and is now in alert');
select is(pg_temp.code($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.riz(),'checked',true))$$)::jsonb->>'message','manual_line','The manual line wins over the automatic one');
select lives_ok($$select pg_temp.act('add_shopping',jsonb_build_object('product_id',pg_temp.riz(),'quantity',1))$$,'Adding again');
select is((select quantity from public.shopping_items where product_id = pg_temp.riz()::uuid),7,'accumulates on the manual line');

-- Threshold removal erases the marks.
select lives_ok($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.pates(),'checked',true))$$,'Check pasta');
select lives_ok($$select pg_temp.act('update_product',jsonb_build_object('product_id',pg_temp.pates(),'minimum',null))$$,'Remove pasta threshold');
select is(pg_temp.mark(pg_temp.pates()),null::public.shopping_marks,'No alert, no mark');

-- Checking never touches stock; clear_checked removes checked lines only.
select lives_ok($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.lait(),'checked',true))$$,'Check milk');
select is(pg_temp.stock(pg_temp.lait()),2,'Checking does not change stock');
select ok((pg_temp.mark(pg_temp.lait())).checked and (pg_temp.mark(pg_temp.lait())).quantity_offset = 3,'Checked line keeps its correction');
select lives_ok($$select pg_temp.act('add_shopping','{"name":"Éponges","quantity":2}')$$,'Free item');
select lives_ok($$select pg_temp.act('update_shopping',jsonb_build_object('shopping_id',(select id from public.shopping_items where name='Éponges'),'checked',true))$$,'Check the free item');
insert into fixture values ('cleared',pg_temp.act('clear_checked','{}'));
select is((select value->>'cleared' from fixture where key='cleared'),'2','Two checked lines cleared');
select is((select count(*) from public.shopping_items where checked),0::bigint,'Checked manual items gone');
select is(pg_temp.mark(pg_temp.lait()),null::public.shopping_marks,'Checked automatic line gone');
select is(pg_temp.stock(pg_temp.lait()),2,'Clearing does not change stock');
select is((select quantity from public.shopping_items where product_id = pg_temp.riz()::uuid),7,'Unchecked lines stay');

-- Grouped deltas: all or nothing, one revision.
insert into fixture values ('rev0',to_jsonb(public.get_reserve_revision(pg_temp.r())));
select is(pg_temp.code($$select pg_temp.act('stock_batch',jsonb_build_object('deltas',jsonb_build_array(jsonb_build_object('product_id',pg_temp.lait(),'delta',1),jsonb_build_object('product_id',pg_temp.riz(),'delta',-1))))$$),'stock_insufficient','One impossible delta refuses the batch');
select is(pg_temp.stock(pg_temp.lait()),2,'Refused batch leaves the other product unchanged');
select is(pg_temp.code($$select pg_temp.act('stock_batch',jsonb_build_object('deltas',jsonb_build_array(jsonb_build_object('product_id',pg_temp.lait(),'delta',1),jsonb_build_object('product_id',pg_temp.lait(),'delta',1))))$$),'invalid_payload','A product appears once per batch');
insert into fixture values ('batch',pg_temp.act('stock_batch',jsonb_build_object('deltas',jsonb_build_array(jsonb_build_object('product_id',pg_temp.lait(),'delta',3),jsonb_build_object('product_id',pg_temp.riz(),'delta',2)))));
select is((pg_temp.stock(pg_temp.lait()),pg_temp.stock(pg_temp.riz())),(5,2),'Batch applied');
select is(public.get_reserve_revision(pg_temp.r()),(select value::bigint+1 from fixture where key='rev0'),'One revision for the batch');
select is((select jsonb_array_length(value->'changes'->'products') from fixture where key='batch'),2,'Receipt carries both products');

-- Put away: confirmed quantities in, listed cart lines out, one transaction, one revision.
select lives_ok($$select pg_temp.act('stock',jsonb_build_object('product_id',pg_temp.lait(),'delta',-4))$$,'Milk in alert again (1)');
select lives_ok($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.lait(),'checked',true))$$,'Milk in the cart');
select lives_ok($$select pg_temp.act('update_shopping',jsonb_build_object('shopping_id',(select id from public.shopping_items where product_id = pg_temp.riz()::uuid),'checked',true))$$,'Rice in the cart');
insert into fixture values ('rev1',to_jsonb(public.get_reserve_revision(pg_temp.r())));
select is(pg_temp.code($$select pg_temp.act('put_away',jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('product_id',pg_temp.lait(),'quantity',0))))$$),'invalid_quantity','Put-away quantities are positive');
select is(pg_temp.code($$select pg_temp.act('put_away',jsonb_build_object('items',jsonb_build_array('00000000-0000-0000-0000-000000000999')))$$)::jsonb->>'message','list_changed','Unknown cart item refused');
insert into fixture values ('put',pg_temp.act('put_away',jsonb_build_object(
  'entries',jsonb_build_array(jsonb_build_object('product_id',pg_temp.lait(),'quantity',2),jsonb_build_object('product_id',pg_temp.riz(),'quantity',7)),
  'items',(select jsonb_agg(id) from public.shopping_items where product_id = pg_temp.riz()::uuid),
  'marks',jsonb_build_array(pg_temp.lait()))));
select is((pg_temp.stock(pg_temp.lait()),pg_temp.stock(pg_temp.riz())),(3,9),'Exactly the confirmed quantities entered the stock');
select is(public.get_reserve_revision(pg_temp.r()),(select value::bigint+1 from fixture where key='rev1'),'One revision for the put-away');
select is((select count(*) from public.shopping_items where product_id = pg_temp.riz()::uuid),0::bigint,'Put-away removes the listed item');
select is(pg_temp.mark(pg_temp.lait()),null::public.shopping_marks,'Put-away removes the listed mark even though milk is still in alert');
select is((select jsonb_array_length(value->'changes'->'removed'->'shopping') from fixture where key='put'),1,'Receipt lists the removed item');
select is((select jsonb_array_length(value->'changes'->'marks') from fixture where key='put'),0,'Receipt says milk has no mark any more');
reset role;

-- Isolation.
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000003","role":"authenticated"}';
set local role authenticated;
select is((select count(*) from public.shopping_marks),0::bigint,'Outsider reads no marks');
insert into fixture values ('other',public.create_reserve(gen_random_uuid(),'Autre'));
select is(pg_temp.code(format($$select public.mutate_reserve(gen_random_uuid(),%L,'stock_batch',jsonb_build_object('deltas',jsonb_build_array(jsonb_build_object('product_id',%L,'delta',1))))$$,(select value->>'reserve_id' from fixture where key='other'),pg_temp.lait())),'product_not_found','A batch cannot move another household''s product');
reset role;
select * from finish();
rollback;
