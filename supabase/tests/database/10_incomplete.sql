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
 ('00000000-0000-0000-0000-000000000002','member@example.test',now(),false);
create temporary table fixture(key text primary key,value jsonb);
grant all on fixture to authenticated,anon;
create function pg_temp.r() returns uuid language sql as $$ select (value->>'reserve_id')::uuid from fixture where key='reserve' $$;
create function pg_temp.code(q text) returns text language plpgsql as $$ begin execute q; return null; exception when others then return sqlerrm; end $$;
create function pg_temp.act(action text, payload jsonb, request uuid default gen_random_uuid()) returns jsonb language sql as $$ select public.mutate_reserve(request,pg_temp.r(),action,payload) $$;
create function pg_temp.stock(product text) returns integer language sql as $$ select quantity from public.product_stock where product_id = product::uuid $$;
create function pg_temp.product(product text) returns public.products language sql as $$ select * from public.products where id = product::uuid $$;
create function pg_temp.got(k text) returns jsonb language sql as $$ select value from fixture where key = k $$;
grant execute on function pg_temp.r(), pg_temp.code(text), pg_temp.act(text,jsonb,uuid), pg_temp.stock(text), pg_temp.product(text), pg_temp.got(text) to authenticated;
-- Ids: galettes (OFF name), anonyme (no name), penne (existing product), sel.
create function pg_temp.galettes() returns text language sql as $$ select '00000000-0000-0000-0000-000000000201' $$;
create function pg_temp.anonyme() returns text language sql as $$ select '00000000-0000-0000-0000-000000000202' $$;
create function pg_temp.penne() returns text language sql as $$ select '00000000-0000-0000-0000-000000000203' $$;
create function pg_temp.sel() returns text language sql as $$ select '00000000-0000-0000-0000-000000000204' $$;
create function pg_temp.scan() returns uuid language sql as $$ select '00000000-0000-0000-0000-000000000301'::uuid $$;
grant execute on function pg_temp.galettes(), pg_temp.anonyme(), pg_temp.penne(), pg_temp.sel(), pg_temp.scan() to authenticated;

select has_column('public','products','incomplete_since','Products can be incomplete');
select has_column('public','shopping_items','created_by','Manual lines record their author');
select ok(not has_function_privilege('authenticated','private.act_create_incomplete(public.reserves,uuid,jsonb)','EXECUTE'),'The new actions are not callable directly');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
insert into fixture values ('reserve',public.create_reserve(gen_random_uuid(),'À compléter'));

-- Creation in Add mode: one scan of the caller, correctable and undoable.
insert into fixture values ('created',pg_temp.act('create_incomplete',jsonb_build_object('id',pg_temp.galettes(),'barcode','3760123450010',
  'name','Galettes de riz','off_barcode','3760123450010','quantity',1),pg_temp.scan()));
select is((pg_temp.got('created')->>'scan_id')::uuid,pg_temp.scan(),'The creation is a scan of the request');
select is((pg_temp.got('created')->>'processed')::integer,1,'One package processed');
select is((pg_temp.got('created')->>'stock')::integer,1,'Receipt carries the confirmed stock');
select ok((pg_temp.got('created')->'changes'->'products'->0->>'incomplete_since') is not null,'Receipt row is incomplete');
select is(pg_temp.stock(pg_temp.galettes()),1,'Stock 1');
select throws_ok($$select created_product from private.scan_operations$$,'42501',null,'Scan records stay private');
reset role;
select ok((select created_product from private.scan_operations where id = pg_temp.scan()),'The scan remembers it created the product');
set local role authenticated;
insert into fixture values ('adjusted',pg_temp.act('adjust_scan',jsonb_build_object('scan_id',pg_temp.scan(),'expected_version',1,'quantity',3)));
select is(pg_temp.stock(pg_temp.galettes()),3,'×3 on the created product');
insert into fixture values ('undone',pg_temp.act('undo_scan',jsonb_build_object('scan_id',pg_temp.scan(),'expected_version',2)));
select is(pg_temp.product(pg_temp.galettes()),null::public.products,'Undoing the creating scan removes the product');
select is((pg_temp.got('undone')->'changes'->'removed'->'products'->>0),pg_temp.galettes(),'Receipt lists the removed product');
select is((pg_temp.got('undone')->>'deleted')::boolean,true,'Receipt says the product is gone');
select is(pg_temp.code($$select pg_temp.act('undo_scan',jsonb_build_object('scan_id',pg_temp.scan(),'expected_version',3))$$)::jsonb->>'message','scan_stale','A cancelled scan cannot be undone twice');

-- Creation without name and without stock (Remove mode, or nothing from Open Food Facts).
select lives_ok($$select pg_temp.act('create_incomplete',jsonb_build_object('id',pg_temp.anonyme(),'barcode','3270190008217'))$$,'Nameless incomplete product');
select is((pg_temp.product(pg_temp.anonyme())).name,null,'Stored without a name');
select is(pg_temp.stock(pg_temp.anonyme()),0,'Stock 0, nothing removed');
select is(pg_temp.code($$select pg_temp.act('create_incomplete','{"name":"Sans code"}')$$),'invalid_payload','An incomplete product needs a barcode');
select is(pg_temp.code($$select pg_temp.act('create_incomplete','{"barcode":"3270190008217"}')$$),'barcode_taken','Same code twice is refused');
select is(pg_temp.code($$select pg_temp.act('create_incomplete','{"barcode":"12","quantity":1}')$$),'invalid_field','Barcode format checked');
select is(pg_temp.code($$select pg_temp.act('create_incomplete','{"barcode":"5000000000001","quantity":-1}')$$),'invalid_quantity','Quantity is never negative');
select is(pg_temp.code($$select pg_temp.act('create_incomplete','{"barcode":"5000000000001","extra":1}')$$),'invalid_payload','Unknown fields refused');
select is(pg_temp.code($$select pg_temp.act('create_product','{"barcode":"5000000000001"}')$$),'invalid_field','A complete product still needs a name');
select is(pg_temp.code($$select pg_temp.act('scan',jsonb_build_object('product_id',pg_temp.anonyme(),'delta',-1))$$),'stock_insufficient','Never below zero');

-- Its manual line is named by the barcode and records its author.
insert into fixture values ('line',pg_temp.act('add_shopping',jsonb_build_object('product_id',pg_temp.anonyme(),'quantity',1)));
select is((select name from public.shopping_items where product_id = pg_temp.anonyme()::uuid),'3270190008217','A nameless product line shows its code');
select is((select created_by from public.shopping_items where product_id = pg_temp.anonyme()::uuid),'00000000-0000-0000-0000-000000000001'::uuid,'Line author recorded');
select is((pg_temp.got('line')->'changes'->'shopping'->0->>'created_by'),'00000000-0000-0000-0000-000000000001','Receipt carries the author');

-- Completing.
select is(pg_temp.code($$select pg_temp.act('complete_product',jsonb_build_object('product_id',pg_temp.anonyme()))$$),'name_required','A product cannot be completed without a name');
select is(pg_temp.code($$select pg_temp.act('complete_product',jsonb_build_object('product_id',pg_temp.anonyme(),'name','  '))$$),'name_required','A blank name is no name');
select is(pg_temp.code($$select pg_temp.act('update_product',jsonb_build_object('product_id',pg_temp.anonyme(),'name','Riz rond'))$$),null,'An incomplete product can be renamed and stays incomplete');
select ok((pg_temp.product(pg_temp.anonyme())).incomplete_since is not null,'Still to complete');
insert into fixture values ('category',to_jsonb((select id from public.categories where reserve_id = pg_temp.r() and key = 'feculents')));
insert into fixture values ('completed',pg_temp.act('complete_product',jsonb_build_object('product_id',pg_temp.anonyme(),'category_id',pg_temp.got('category')#>>'{}','minimum',2,'target',4)));
select is((pg_temp.product(pg_temp.anonyme())).incomplete_since,null,'Complete');
select is((pg_temp.product(pg_temp.anonyme())).category_id,(pg_temp.got('category')#>>'{}')::uuid,'Category chosen');
select is((select (minimum,target)::text from public.product_stock where product_id = pg_temp.anonyme()::uuid),'(2,4)','Threshold and target set');
select is(pg_temp.code($$select pg_temp.act('update_product',jsonb_build_object('product_id',pg_temp.anonyme(),'name',null))$$),'invalid_field','A complete product cannot lose its name');
select is(pg_temp.code($$select pg_temp.act('complete_product',jsonb_build_object('product_id',pg_temp.anonyme(),'minimum',-1))$$),'invalid_field','Thresholds checked');
select is(pg_temp.code($$select pg_temp.act('complete_product','{"product_id":"00000000-0000-0000-0000-00000000dead","name":"X"}')$$),'product_not_found','Unknown product');

-- Merging a new code into an existing product.
select lives_ok($$select pg_temp.act('create_product',jsonb_build_object('id',pg_temp.penne(),'name','Penne','barcode','8076802085738','initial_quantity',1,'minimum',3))$$,'Existing product');
select lives_ok($$select pg_temp.act('create_incomplete',jsonb_build_object('id',pg_temp.sel(),'barcode','8076809513753','quantity',2))$$,'New packaging scanned twice');
select is(pg_temp.code($$select pg_temp.act('merge_product',jsonb_build_object('product_id',pg_temp.penne(),'into_id',pg_temp.anonyme()))$$),'product_complete','Only an incomplete product is merged away');
select is(pg_temp.code($$select pg_temp.act('merge_product',jsonb_build_object('product_id',pg_temp.sel(),'into_id',pg_temp.sel()))$$),'invalid_payload','Not into itself');
insert into fixture values ('merged',pg_temp.act('merge_product',jsonb_build_object('product_id',pg_temp.sel(),'into_id',pg_temp.penne())));
select is(pg_temp.product(pg_temp.sel()),null::public.products,'The incomplete product is gone');
select is((pg_temp.product(pg_temp.penne())).barcode,'8076802085738','The existing product keeps its code (phase 4)');
select is((select array_agg(barcode)::text from public.product_barcodes where product_id = pg_temp.penne()::uuid),'{8076809513753}','And gains the new one');
select is(pg_temp.stock(pg_temp.penne()),3,'And the stock (1 + 2)');
select is((pg_temp.got('merged')->'changes'->'removed'->'products'->>0),pg_temp.sel(),'Receipt removes the merged product');
select is((pg_temp.got('merged')->'changes'->'products'->0->>'quantity')::integer,3,'Receipt carries the new stock');
select is((pg_temp.got('merged')->'changes'->'products'->0->'barcodes'),'["8076809513753"]'::jsonb,'Receipt carries the extra code');

-- Shared lookup delay: capped at 10 minutes.
reset role;
update private.product_lookup_gate set next_allowed_at=clock_timestamp(),blocked_reason='cooldown';
set local role authenticated;
insert into fixture values ('day',public.claim_product_lookup_slot(86400));
select ok((pg_temp.got('day')->>'retry_after_seconds')::integer between 599 and 600,'A day requested gives 10 minutes');
insert into fixture values ('again',public.claim_product_lookup_slot(86400));
select ok((pg_temp.got('again')->>'retry_after_seconds')::integer <= 600,'Repeated requests never extend past the cap');
select throws_ok($$select public.claim_product_lookup_slot(86401)$$,'22023',null,'Out of range delay still refused');
reset role;
update private.product_lookup_gate set next_allowed_at='-infinity',blocked_reason='cooldown';

select * from finish();
rollback;
