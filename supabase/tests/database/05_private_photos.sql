begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions,pg_temp;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as signature from pg_proc p join pg_depend d on d.objid=p.oid join pg_extension e on e.oid=d.refobjid where e.extname='pgtap' and d.deptype='e' loop
    execute format('grant execute on function %s to authenticated, anon',f.signature);
  end loop;
end $$;
grant usage on schema extensions to authenticated,anon;
select no_plan();
insert into auth.users(id,email,email_confirmed_at,is_anonymous) values
('00000000-0000-0000-0000-000000000001','photo-owner@example.test',now(),false),
('00000000-0000-0000-0000-000000000002','photo-member@example.test',now(),false),
('00000000-0000-0000-0000-000000000003','photo-outsider@example.test',now(),false),
('00000000-0000-0000-0000-000000000004','photo-unconfirmed@example.test',null,false);
insert into public.reserves(id,name,owner_id) values('00000000-0000-0000-0000-000000000010','Photos','00000000-0000-0000-0000-000000000001');
insert into public.reserve_members(reserve_id,user_id,role) values
('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000001','owner'),
('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000002','member');
insert into public.products(id,reserve_id,name,photo_path) values
('00000000-0000-0000-0000-000000000020','00000000-0000-0000-0000-000000000010','Legacy','00000000-0000-0000-0000-000000000010/00000000-0000-0000-0000-000000000020/legacy.webp');
insert into public.product_stock(product_id,reserve_id) values ('00000000-0000-0000-0000-000000000020','00000000-0000-0000-0000-000000000010');

-- A minimal JPEG-signed body, its digest and a photo intention through the public RPC.
create function pg_temp.body(fill text default '00') returns text language sql as $$ select encode(decode('ffd8'||repeat(fill,100),'hex'),'base64') $$;
create function pg_temp.digest(b text) returns text language sql as $$ select encode(extensions.digest(decode(b,'base64'),'sha256'),'hex') $$;
create function pg_temp.photo(k integer, expected text, data text, hash text default 'auto', product uuid default '00000000-0000-0000-0000-000000000020') returns jsonb language sql as $$
  select public.mutate_reserve(('00000000-0000-0000-0000-'||lpad(k::text,12,'0'))::uuid,'00000000-0000-0000-0000-000000000010','photo',
    jsonb_strip_nulls(jsonb_build_object('product_id',product,'expected_path',expected,
      'expected_version',(select photo_version from public.products where id=product),
      'hash',case when hash='auto' then case when data is null then null else pg_temp.digest(data) end else hash end,
      'data',data)) || case when expected is null then '{"expected_path":null}'::jsonb else '{}'::jsonb end
      || case when hash is null or (hash='auto' and data is null) then '{"hash":null}'::jsonb else '{}'::jsonb end)
$$;
grant execute on function pg_temp.body(text), pg_temp.digest(text), pg_temp.photo(integer,text,text,text,uuid) to authenticated;

select is((select photo_path from public.products where id='00000000-0000-0000-0000-000000000020'),'00000000-0000-0000-0000-000000000010/00000000-0000-0000-0000-000000000020/legacy.webp','Migration preserves legacy references');
select ok(not has_table_privilege('authenticated','private.product_photos','select'),'No direct photo table read');
select ok(not has_table_privilege('service_role','private.product_photos','insert'),'No service-role photo writer');
select ok(to_regprocedure('public.commit_product_photo(uuid,uuid,uuid,uuid,text,bigint,text,text,integer,integer)') is null,'Edge processor entry point removed');
select ok(to_regclass('private.photo_rate') is null,'Processing budget table removed');
select ok(not has_function_privilege('anon','public.read_product_photo(uuid,uuid,text)','execute'),'Anonymous download denied');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid='public.read_product_photo(uuid,uuid,text)'::regprocedure),'Reader pins an empty search_path');

set local request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
select lives_ok($$select pg_temp.photo(100,(select photo_path from public.products where id='00000000-0000-0000-0000-000000000020'),pg_temp.body())$$,'Member upload replaces an unresolved legacy photo');
reset role;
select is((select count(*) from private.product_photos where reserve_id='00000000-0000-0000-0000-000000000010'),1::bigint,'One committed binary only');
select is((select count(*) from private.requests where parameters::text like '%/9j%' or response::text like '%/9j%'),0::bigint,'Receipts contain no image bytes');
select ok((select parameters->'payload' ? 'hash' and not (parameters->'payload' ? 'data') from private.requests where request_id='00000000-0000-0000-0000-000000000100'),'Receipt keeps the digest, not the bytes');
set local role authenticated;
select is((public.mutate_reserve('00000000-0000-0000-0000-000000000100','00000000-0000-0000-0000-000000000010','photo',jsonb_build_object('product_id','00000000-0000-0000-0000-000000000020','expected_path','00000000-0000-0000-0000-000000000010/00000000-0000-0000-0000-000000000020/legacy.webp','expected_version',0,'hash',pg_temp.digest(pg_temp.body()),'data',pg_temp.body()))->>'revision')::integer,1,'Replay returns the original receipt');
select is((public.mutate_reserve('00000000-0000-0000-0000-000000000100','00000000-0000-0000-0000-000000000010','photo',jsonb_build_object('product_id','00000000-0000-0000-0000-000000000020','expected_path','00000000-0000-0000-0000-000000000010/00000000-0000-0000-0000-000000000020/legacy.webp','expected_version',0,'hash',pg_temp.digest(pg_temp.body())))->>'revision')::integer,1,'Replay without the bytes also returns the original receipt');
select throws_ok($$select pg_temp.photo(101,null,pg_temp.body())$$,'PGRST',null,'Stale replacement rejected');
select throws_ok($$select pg_temp.photo(102,(select photo_path from public.products where id='00000000-0000-0000-0000-000000000020'),repeat('x',666669),repeat('b',64))$$,'22023',null,'Byte budget enforced');
select throws_ok($$select pg_temp.photo(103,(select photo_path from public.products where id='00000000-0000-0000-0000-000000000020'),pg_temp.body(),repeat('b',64))$$,'22023',null,'Digest must match the bytes');
select throws_ok($$select pg_temp.photo(104,(select photo_path from public.products where id='00000000-0000-0000-0000-000000000020'),encode('not a jpeg but long enough to pass the size floor of one hundred bytes......................................','base64'))$$,'22023',null,'JPEG signature required');
reset role;
select is((select count(*) from private.requests where request_id in ('00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000103')),0::bigint,'Failed writes have no success receipt');

set local request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000002","role":"authenticated"}';
set local role authenticated;
select ok(public.read_product_photo('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000020',(select photo_path from public.products where id='00000000-0000-0000-0000-000000000020')) is not null,'Second member reads the photo');
select is(public.read_product_photo('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000099',(select photo_path from public.products where id='00000000-0000-0000-0000-000000000020')),null::jsonb,'Forged product path returns no bytes');
reset role;
set local request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000003","role":"authenticated"}';
set local role authenticated;
select throws_ok($$select public.read_product_photo('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000020','anything')$$,'42501',null,'Other household cannot read');
select throws_ok($$select pg_temp.photo(105,null,pg_temp.body())$$,'42501',null,'Other household cannot write');
reset role;
set local request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000004","role":"authenticated"}';
set local role authenticated;
select throws_ok($$select public.read_product_photo('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000020','anything')$$,'42501',null,'Unconfirmed user denied');
reset role;

set local request.jwt.claims='{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
select lives_ok($$select public.mutate_reserve(gen_random_uuid(),'00000000-0000-0000-0000-000000000010','update_product','{"product_id":"00000000-0000-0000-0000-000000000020","name":"Renamed"}')$$,'Metadata update keeps the photo');
reset role;
select is((select count(*) from private.product_photos where reserve_id='00000000-0000-0000-0000-000000000010'),1::bigint,'Metadata edit retains committed binary');
set local role authenticated;
select ok((pg_temp.photo(106,null,null,repeat('c',64))->>'aborted')::boolean,'Retry without its bytes fences the intention');
reset role;
select is((select count(*) from private.requests where request_id='00000000-0000-0000-0000-000000000106'),1::bigint,'Fence is stored as a receipt');
set local role authenticated;
select ok((pg_temp.photo(106,null,null,repeat('c',64))->>'aborted')::boolean,'Delayed attempt with the same key returns the fence');
select lives_ok($$select pg_temp.photo(107,(select photo_path from public.products where id='00000000-0000-0000-0000-000000000020'),null,null)$$,'Removal commits');
reset role;
select is((select count(*) from private.product_photos where reserve_id='00000000-0000-0000-0000-000000000010'),0::bigint,'Removal deletes bytes');
select is((select photo_path from public.products where id='00000000-0000-0000-0000-000000000020'),null::text,'Removal clears the reference');
set local role authenticated;
select lives_ok($$select pg_temp.photo(108,null,pg_temp.body('11'))$$,'Replacement after removal succeeds');
select lives_ok($$select public.mutate_reserve(gen_random_uuid(),'00000000-0000-0000-0000-000000000010','delete_product','{"product_id":"00000000-0000-0000-0000-000000000020"}')$$,'Product deletion');
reset role;
select is((select count(*) from private.product_photos where reserve_id='00000000-0000-0000-0000-000000000010'),0::bigint,'Product deletion cascades without orphans');

-- Household cap.
insert into public.products(id,reserve_id,name)
select ('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'00000000-0000-0000-0000-000000000010','Quota' from generate_series(1001,1040) n;
insert into private.product_photos(product_id,reserve_id,path,bytes)
select id,reserve_id,reserve_id::text||'/'||id::text||'/quota.jpg',decode('ffd8'||repeat('00',100),'hex') from public.products where reserve_id='00000000-0000-0000-0000-000000000010';
update public.products p set photo_path=f.path from private.product_photos f where p.id=f.product_id;
insert into public.products(id,reserve_id,name) values('00000000-0000-0000-0000-000000000020','00000000-0000-0000-0000-000000000010','Over quota');
set local role authenticated;
select throws_ok($$select pg_temp.photo(109,null,pg_temp.body())$$,'23514',null,'Forty-first photo refused');
reset role;
select is((select count(*) from private.product_photos where reserve_id='00000000-0000-0000-0000-000000000010'),40::bigint,'Refusal leaves quota and existing photos intact');
set local role authenticated;
select lives_ok($$select pg_temp.photo(110,(select photo_path from public.products where id='00000000-0000-0000-0000-000000001001'),pg_temp.body('22'),'auto','00000000-0000-0000-0000-000000001001')$$,'Replacing at the cap is allowed');
reset role;
select is((select count(*) from private.product_photos where reserve_id='00000000-0000-0000-0000-000000000010'),40::bigint,'Replacement does not keep an obsolete binary');
select * from finish();
rollback;
