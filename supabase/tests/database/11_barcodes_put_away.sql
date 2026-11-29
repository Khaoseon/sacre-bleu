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
create function pg_temp.product(product text) returns public.products language sql as $$ select * from public.products where id = product::uuid $$;
create function pg_temp.extras(product text) returns text language sql as $$ select coalesce(array_agg(barcode order by created_at,barcode),'{}')::text from public.product_barcodes where product_id = product::uuid $$;
create function pg_temp.mark(product text) returns public.shopping_marks language sql as $$ select * from public.shopping_marks where product_id = product::uuid $$;
create function pg_temp.got(k text) returns jsonb language sql as $$ select value from fixture where key = k $$;
create function pg_temp.revision() returns bigint language sql as $$ select revision from public.reserves where id = pg_temp.r() $$;
grant execute on function pg_temp.r(), pg_temp.code(text), pg_temp.act(text,jsonb,uuid), pg_temp.stock(text), pg_temp.product(text), pg_temp.extras(text), pg_temp.mark(text), pg_temp.got(text), pg_temp.revision() to authenticated;
-- Ids: penne (two packagings), thon, lait (threshold 4, target 6), cafe (threshold 2).
create function pg_temp.penne() returns text language sql as $$ select '00000000-0000-0000-0000-000000000401' $$;
create function pg_temp.neuf() returns text language sql as $$ select '00000000-0000-0000-0000-000000000402' $$;
create function pg_temp.thon() returns text language sql as $$ select '00000000-0000-0000-0000-000000000403' $$;
create function pg_temp.lait() returns text language sql as $$ select '00000000-0000-0000-0000-000000000404' $$;
create function pg_temp.cafe() returns text language sql as $$ select '00000000-0000-0000-0000-000000000405' $$;
create function pg_temp.line() returns text language sql as $$ select '00000000-0000-0000-0000-000000000501' $$;
create function pg_temp.free() returns text language sql as $$ select '00000000-0000-0000-0000-000000000502' $$;
grant execute on function pg_temp.penne(), pg_temp.neuf(), pg_temp.thon(), pg_temp.lait(), pg_temp.cafe(), pg_temp.line(), pg_temp.free() to authenticated;

select has_table('public','product_barcodes','Extra barcodes have their own table');
select ok((select relrowsecurity from pg_class where oid='public.product_barcodes'::regclass),'RLS enabled on extra barcodes');
select ok(not has_table_privilege('authenticated','public.product_barcodes','INSERT'),'Extra barcodes are written only through actions');
select ok(not has_table_privilege('authenticated','public.product_barcodes','DELETE'),'Nor deleted directly');
select ok(not has_function_privilege('authenticated','private.act_remove_barcode(public.reserves,uuid,jsonb)','EXECUTE'),'Actions are not callable directly');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
insert into fixture values ('reserve',public.create_reserve(gen_random_uuid(),'Codes'));
select lives_ok($$select pg_temp.act('create_product',jsonb_build_object('id',pg_temp.penne(),'name','Penne','barcode','8076802085738','initial_quantity',1))$$,'Penne, old packaging');
select lives_ok($$select pg_temp.act('create_product',jsonb_build_object('id',pg_temp.thon(),'name','Thon','barcode','3263850000014','initial_quantity',2))$$,'Thon');

-- 2. Merge adds the code instead of replacing it.
select lives_ok($$select pg_temp.act('create_incomplete',jsonb_build_object('id',pg_temp.neuf(),'barcode','8076809513753','quantity',2))$$,'New packaging scanned twice');
insert into fixture values ('merged',pg_temp.act('merge_product',jsonb_build_object('product_id',pg_temp.neuf(),'into_id',pg_temp.penne())));
select is((pg_temp.product(pg_temp.penne())).barcode,'8076802085738','Main code kept');
select is(pg_temp.extras(pg_temp.penne()),'{8076809513753}','New code added');
select is(pg_temp.stock(pg_temp.penne()),3,'Stock moved once (1 + 2)');
select is(pg_temp.got('merged')->'changes'->'products'->0->'barcodes','["8076809513753"]'::jsonb,'Receipt carries the extra code');
select is((select public.get_reserve_snapshot(pg_temp.r())->'products') @> jsonb_build_array(jsonb_build_object('id',pg_temp.penne(),'barcodes',jsonb_build_array('8076809513753'))),true,'Snapshot carries the extra code');
select is((select public.get_reserve_snapshot(pg_temp.r())->'products') @> jsonb_build_array(jsonb_build_object('id',pg_temp.thon(),'barcodes','[]'::jsonb)),true,'A product without extra code has an empty list');

-- 1. One code, one product, whichever table holds it.
select is(pg_temp.code($$select pg_temp.act('create_product','{"name":"Doublon","barcode":"8076809513753"}')$$),'barcode_taken','An extra code cannot be another product''s main code (create)');
select is(pg_temp.code($$select pg_temp.act('update_product',jsonb_build_object('product_id',pg_temp.thon(),'barcode','8076809513753'))$$),'barcode_taken','… nor by update');
select is(pg_temp.code($$select pg_temp.act('create_incomplete','{"barcode":"8076809513753","quantity":1}')$$),'barcode_taken','… nor by an unknown scan');
select is(pg_temp.code($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.thon(),'barcode','8076802085738'))$$),'barcode_taken','A main code cannot become another product''s extra code');
select is(pg_temp.code($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.thon(),'barcode','8076809513753'))$$),'barcode_taken','An extra code cannot be taken twice');
select is(pg_temp.code($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','8076802085738'))$$),'barcode_taken','A product''s own main code is not added again');
select is(pg_temp.code($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','12'))$$),'invalid_barcode','Barcode format checked');
select is(pg_temp.code($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','5000000000001','extra',1))$$),'invalid_payload','Unknown fields refused');
select is(pg_temp.extras(pg_temp.thon()),'{}','Refusals wrote nothing');

-- Typed second code, then promotion of an extra code as main code.
select lives_ok($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','5000000000001'))$$,'Second code typed on the sheet');
select is(pg_temp.extras(pg_temp.penne()),'{8076809513753,5000000000001}','Extra codes, oldest first');
select lives_ok($$select pg_temp.act('update_product',jsonb_build_object('product_id',pg_temp.penne(),'barcode','5000000000001'))$$,'An own extra code can become the main code');
select is((pg_temp.product(pg_temp.penne())).barcode,'5000000000001','Promoted');
select is(pg_temp.extras(pg_temp.penne()),'{8076809513753}','The promoted code is no longer an extra code');

-- 3. Removing codes.
insert into fixture values ('removed',pg_temp.act('remove_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','8076809513753')));
select is(pg_temp.extras(pg_temp.penne()),'{}','Extra code removed');
select is(pg_temp.got('removed')->'changes'->'products'->0->'barcodes','[]'::jsonb,'Receipt says so');
select lives_ok($$select pg_temp.act('create_incomplete','{"barcode":"8076809513753"}')$$,'The removed code is free again');
select is(pg_temp.code($$select pg_temp.act('remove_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','8076809513753'))$$),'barcode_not_found','Only its own codes');
select lives_ok($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','5000000000002'))$$,'Another extra code');
select lives_ok($$select pg_temp.act('remove_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','5000000000001'))$$,'Removing the main code');
select is((pg_temp.product(pg_temp.penne())).barcode,'5000000000002','The oldest extra code becomes the main code');
select is(pg_temp.extras(pg_temp.penne()),'{}','And leaves the extra list');
select lives_ok($$select pg_temp.act('remove_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','5000000000002'))$$,'Removing the last code');
select is((pg_temp.product(pg_temp.penne())).barcode,null,'A complete product may have no code');
select is(pg_temp.code($$select pg_temp.act('remove_barcode',(select jsonb_build_object('product_id',id,'barcode',barcode) from public.products where barcode = '8076809513753'))$$),'invalid_field','An incomplete product keeps its only code');
select lives_ok($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','8076802085738'))$$,'Without main code, an added code becomes it');
select is((pg_temp.product(pg_temp.penne())).barcode,'8076802085738','Main code set');
select lives_ok($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.thon(),'barcode','3263850000021'))$$,'Thon gains an extra code');
select lives_ok($$select pg_temp.act('delete_product',jsonb_build_object('product_id',pg_temp.thon()))$$,'Deleting a product');
select lives_ok($$select pg_temp.act('create_product','{"name":"Nouveau thon","barcode":"3263850000021"}')$$,'… frees its extra codes');

-- 4. Put away with « Pas trouvé ».
select lives_ok($$select pg_temp.act('create_product',jsonb_build_object('id',pg_temp.lait(),'name','Lait','minimum',4,'target',6,'initial_quantity',1))$$,'Lait in alert (1 < 4)');
select lives_ok($$select pg_temp.act('create_product',jsonb_build_object('id',pg_temp.cafe(),'name','Café','minimum',2,'initial_quantity',0))$$,'Café in alert');
select lives_ok($$select pg_temp.act('add_shopping',jsonb_build_object('id',pg_temp.line(),'product_id',pg_temp.penne(),'quantity',2))$$,'Manual linked line');
select lives_ok($$select pg_temp.act('add_shopping',jsonb_build_object('id',pg_temp.free(),'name','Citrons','quantity',3))$$,'Free line');
select lives_ok($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.lait(),'checked',true))$$,'Lait checked');
select lives_ok($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.cafe(),'checked',true,'quantity',3))$$,'Café checked, corrected to 3');
select lives_ok($$select pg_temp.act('update_shopping',jsonb_build_object('shopping_id',pg_temp.line(),'checked',true))$$,'Penne checked');
select lives_ok($$select pg_temp.act('update_shopping',jsonb_build_object('shopping_id',pg_temp.free(),'checked',true))$$,'Citrons checked');
-- 5. Checking never changes stock.
select is((pg_temp.stock(pg_temp.lait()),pg_temp.stock(pg_temp.cafe()),pg_temp.stock(pg_temp.penne()))::text,'(1,0,3)','Checking left every stock unchanged');

select is(pg_temp.code($$select pg_temp.act('put_away',jsonb_build_object('items',jsonb_build_array(pg_temp.line()),'unchecked_items',jsonb_build_array(pg_temp.line())))$$),'invalid_payload','A line is either put away or not found');
select is(pg_temp.code($$select pg_temp.act('put_away',jsonb_build_object('unchecked_items',jsonb_build_array('00000000-0000-0000-0000-000000000999')))$$),'shopping_not_found','Unknown line not found');
select is(pg_temp.code($$select pg_temp.act('put_away',jsonb_build_object('unchecked_items','{}'::jsonb))$$),'invalid_payload','Lists only');
insert into fixture values ('before',to_jsonb(pg_temp.revision()));
insert into fixture values ('put',pg_temp.act('put_away',jsonb_build_object(
  'entries',jsonb_build_array(jsonb_build_object('product_id',pg_temp.lait(),'quantity',5),jsonb_build_object('product_id',pg_temp.penne(),'quantity',2)),
  'items',jsonb_build_array(pg_temp.line(),pg_temp.free()),'marks',jsonb_build_array(pg_temp.lait()),
  'unchecked_marks',jsonb_build_array(pg_temp.cafe())),'00000000-0000-0000-0000-000000000601'));
select is(pg_temp.revision(),(pg_temp.got('before')#>>'{}')::bigint+1,'One revision');
select is((pg_temp.stock(pg_temp.lait()),pg_temp.stock(pg_temp.penne()),pg_temp.stock(pg_temp.cafe()))::text,'(6,5,0)','Stock entered; the line not found moved nothing');
select is((select count(*) from public.shopping_items where reserve_id = pg_temp.r()),0::bigint,'Put away manual lines left the list');
select is((select (checked,dismissed,quantity_offset)::text from public.shopping_marks where product_id = pg_temp.cafe()::uuid),'(f,f,1)','Café not found: unchecked, its correction kept');
select is((select count(*) from public.shopping_marks where product_id = pg_temp.lait()::uuid),0::bigint,'Lait mark gone');
select is(jsonb_array_length(pg_temp.got('put')->'changes'->'removed'->'shopping'),2,'Receipt removes both lines');
select ok(pg_temp.got('put')->'changes'->'marks' @> jsonb_build_array(jsonb_build_object('product_id',pg_temp.cafe(),'checked',false)),'Receipt carries the unchecked mark');
-- Replay: same receipt, no double entry.
select is(pg_temp.act('put_away',jsonb_build_object(
  'entries',jsonb_build_array(jsonb_build_object('product_id',pg_temp.lait(),'quantity',5),jsonb_build_object('product_id',pg_temp.penne(),'quantity',2)),
  'items',jsonb_build_array(pg_temp.line(),pg_temp.free()),'marks',jsonb_build_array(pg_temp.lait()),
  'unchecked_marks',jsonb_build_array(pg_temp.cafe())),'00000000-0000-0000-0000-000000000601'),pg_temp.got('put'),'A replay returns the same receipt');
select is((pg_temp.stock(pg_temp.lait()),pg_temp.stock(pg_temp.penne()))::text,'(6,5)','… without entering the stock twice');

-- A refusal writes nothing: a line deleted meanwhile.
select lives_ok($$select pg_temp.act('add_shopping',jsonb_build_object('id',pg_temp.free(),'name','Citrons','quantity',3))$$,'Free line again');
select lives_ok($$select pg_temp.act('mark_shopping',jsonb_build_object('product_id',pg_temp.cafe(),'checked',true))$$,'Café checked again');
select lives_ok($$select pg_temp.act('delete_shopping',jsonb_build_object('shopping_id',pg_temp.free()))$$,'The other phone deletes the line');
insert into fixture values ('before2',to_jsonb(pg_temp.revision()));
select is(pg_temp.code($$select pg_temp.act('put_away',jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('product_id',pg_temp.cafe(),'quantity',3)),
  'items',jsonb_build_array(pg_temp.free()),'marks',jsonb_build_array(pg_temp.cafe())))$$)::jsonb->>'message','list_changed','Refused: the line is gone');
select is(pg_temp.stock(pg_temp.cafe()),0,'Nothing entered');
select is((pg_temp.mark(pg_temp.cafe())).checked,true,'Nothing unchecked');
select is(pg_temp.revision(),(pg_temp.got('before2')#>>'{}')::bigint,'No revision');

-- Review fence: the same checked line put away by both phones enters its stock once; a line
-- the other phone unchecked is not put away.
select lives_ok($$select pg_temp.act('put_away',jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('product_id',pg_temp.cafe(),'quantity',3)),
  'marks',jsonb_build_array(pg_temp.cafe())))$$,'First phone puts Café away');
select is(pg_temp.stock(pg_temp.cafe()),3,'Stock entered');
select is(pg_temp.code($$select pg_temp.act('put_away',jsonb_build_object('entries',jsonb_build_array(jsonb_build_object('product_id',pg_temp.cafe(),'quantity',3)),
  'marks',jsonb_build_array(pg_temp.cafe())))$$)::jsonb->>'message','list_changed','Second phone, same line: refused');
select is(pg_temp.stock(pg_temp.cafe()),3,'Never entered twice');
select lives_ok($$select pg_temp.act('add_shopping',jsonb_build_object('id',pg_temp.free(),'name','Citrons','quantity',3))$$,'A free line, not checked');
select is(pg_temp.code($$select pg_temp.act('put_away',jsonb_build_object('items',jsonb_build_array(pg_temp.free())))$$)::jsonb->>'message','list_changed','An unchecked line is not put away');
select is((select count(*) from public.shopping_items where id = pg_temp.free()::uuid),1::bigint,'It stays on the list');

-- Outsider: neither reads nor writes codes.
reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000003","role":"authenticated"}';
set local role authenticated;
select is((select count(*) from public.product_barcodes),0::bigint,'An outsider reads no code');
select is(pg_temp.code($$select pg_temp.act('add_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','5000000000009'))$$),'reserve_forbidden','… and cannot add one');
select is(pg_temp.code($$select pg_temp.act('remove_barcode',jsonb_build_object('product_id',pg_temp.penne(),'barcode','8076802085738'))$$),'reserve_forbidden','… nor remove one');

select * from finish();
rollback;
