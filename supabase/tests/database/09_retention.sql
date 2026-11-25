begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_temp;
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
-- Receipts and a scan of various ages, for both accounts.
insert into private.requests(actor_id,request_id,parameters,response,created_at) values
 ('00000000-0000-0000-0000-000000000001',gen_random_uuid(),'{}','{}',now()-interval '31 days'),
 ('00000000-0000-0000-0000-000000000002',gen_random_uuid(),'{}','{}',now()-interval '45 days'),
 ('00000000-0000-0000-0000-000000000002',gen_random_uuid(),'{}','{}',now()-interval '29 days'),
 ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-00000000aaaa','{}','{}',now());
insert into private.scan_operations(id,reserve_id,product_id,actor_id,mode,quantity,last_revision,last_stock_version,created_at) values
 (gen_random_uuid(),'00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000002',1,1,0,1,now()-interval '40 days'),
 (gen_random_uuid(),'00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000101','00000000-0000-0000-0000-000000000002',1,1,0,1,now()-interval '1 day');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
select lives_ok($$select public.mutate_reserve(gen_random_uuid(),'00000000-0000-0000-0000-000000000010','stock','{"product_id":"00000000-0000-0000-0000-000000000101","delta":1}')$$,'A write');
reset role;
select is((select count(*) from private.requests where created_at < now()-interval '30 days'),0::bigint,'Receipts older than 30 days purged, for every account');
select is((select count(*) from private.requests where actor_id='00000000-0000-0000-0000-000000000002'),2::bigint,'Recent receipts kept');
select is((select count(*) from private.scan_operations),1::bigint,'Scan records older than 30 days purged');
select is((select count(*) from private.requests where actor_id='00000000-0000-0000-0000-000000000001' and created_at > now()-interval '1 minute'),1::bigint,'The new receipt is kept');

-- Deleting the member account from the dashboard.
delete from auth.users where id='00000000-0000-0000-0000-000000000002';
select is((select count(*) from public.reserve_members where user_id='00000000-0000-0000-0000-000000000002'),0::bigint,'Membership removed with the account');
select is((select count(*) from private.requests where actor_id='00000000-0000-0000-0000-000000000002'),0::bigint,'Receipts removed with the account');
select is((select count(*) from private.scan_operations where actor_id='00000000-0000-0000-0000-000000000002'),0::bigint,'Scan records removed with the account');
select is((select count(*) from public.products),1::bigint,'Shared catalogue kept');
select is((select quantity from public.product_stock),4,'Shared stock kept');
-- The owner stays protected: the other member's reserve is never deleted as a side effect.
select throws_ok($$delete from auth.users where id='00000000-0000-0000-0000-000000000001'$$,'23503',null,'Owner account protected while it owns a reserve');
select * from finish();
rollback;
