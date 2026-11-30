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
insert into public.reserves(id,name,owner_id) values ('00000000-0000-0000-0000-000000000010','Rétention','00000000-0000-0000-0000-000000000001');
insert into public.reserve_members(reserve_id,user_id,role) values
 ('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000001','owner'),
 ('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000002','member');
insert into public.products(id,reserve_id,name) values ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000010','Riz');
insert into public.product_stock(product_id,reserve_id,quantity) values ('00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000010',3);
-- An old receipt of a real intention (+5), other old and recent receipts, old and recent scans.
insert into private.requests(actor_id,request_id,parameters,response,created_at) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000a',
   jsonb_build_object('action','stock','reserve_id','00000000-0000-0000-0000-000000000010','payload',jsonb_build_object('product_id','00000000-0000-0000-0000-000000000101','delta',5)),
   '{"revision":1}',now()-interval '31 days'),
 ('00000000-0000-0000-0000-000000000002',gen_random_uuid(),'{}','{}',now()-interval '45 days'),
 ('00000000-0000-0000-0000-000000000001',gen_random_uuid(),'{}','{}',now()-interval '29 days');
insert into private.scan_operations(id,reserve_id,product_id,actor_id,mode,quantity,last_revision,last_stock_version,created_at) values
 (gen_random_uuid(),'00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000001',1,1,0,1,now()-interval '40 days'),
 (gen_random_uuid(),'00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000001',1,1,0,1,now()-interval '1 day'),
 (gen_random_uuid(),'00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000002',1,1,0,1,now()-interval '40 days');

select ok((select relrowsecurity from pg_class where oid='private.request_tombstones'::regclass),'Tombstones are private');
select ok(not has_table_privilege('authenticated','private.request_tombstones','SELECT'),'No client reads tombstones');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
select lives_ok($$select public.mutate_reserve(gen_random_uuid(),'00000000-0000-0000-0000-000000000010','stock','{"product_id":"00000000-0000-0000-0000-000000000101","delta":1}')$$,'The owner writes');
reset role;
select is((select count(*) from private.requests where actor_id='00000000-0000-0000-0000-000000000001' and created_at < now()-interval '30 days'),0::bigint,'The writer''s receipts older than 30 days are purged');
select is((select count(*) from private.requests where actor_id='00000000-0000-0000-0000-000000000001'),2::bigint,'Its recent and new receipts are kept');
select is((select count(*) from private.requests where actor_id='00000000-0000-0000-0000-000000000002'),1::bigint,'Another account''s rows are left to its own writes');
select is((select count(*) from private.scan_operations where actor_id='00000000-0000-0000-0000-000000000001'),1::bigint,'The writer''s old scan records are purged');
select is((select count(*) from private.request_tombstones where actor_id='00000000-0000-0000-0000-000000000001'),1::bigint,'A purged receipt leaves a tombstone');

-- Resuming the purged intention after 30 days never applies it twice.
set local role authenticated;
select throws_ok($$select public.mutate_reserve('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000010','stock','{"product_id":"00000000-0000-0000-0000-000000000101","delta":5}')$$,'22023','request_expired','A replay of a purged request is refused');
reset role;
select is((select quantity from public.product_stock where product_id='00000000-0000-0000-0000-000000000101'),4,'Stock unchanged by the refused replay');

-- Deleting the member account from the dashboard.
select is((select revision from public.reserves where id='00000000-0000-0000-0000-000000000010'),1::bigint,'Revision before the deletion');
delete from auth.users where id='00000000-0000-0000-0000-000000000002';
select is((select count(*) from public.reserve_members where user_id='00000000-0000-0000-0000-000000000002'),0::bigint,'Membership removed with the account');
select is((select count(*) from private.requests where actor_id='00000000-0000-0000-0000-000000000002'),0::bigint,'Receipts removed with the account');
select is((select count(*) from private.scan_operations where actor_id='00000000-0000-0000-0000-000000000002'),0::bigint,'Scan records removed with the account');
select is((select revision from public.reserves where id='00000000-0000-0000-0000-000000000010'),2::bigint,'The other phone sees a new revision');
select is((select quantity from public.product_stock where product_id='00000000-0000-0000-0000-000000000101'),4,'Shared stock kept');
-- The owner stays protected: the other member's reserve is never deleted as a side effect.
select throws_ok($$delete from auth.users where id='00000000-0000-0000-0000-000000000001'$$,'23503',null,'Owner account protected while it owns a reserve');
select lives_ok($$delete from public.reserves where id='00000000-0000-0000-0000-000000000010'$$,'Deleting a reserve still cascades through its memberships');
select * from finish();
rollback;
