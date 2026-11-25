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
create function pg_temp.r(k text default 'reserve') returns uuid language sql as $$ select (value->>'reserve_id')::uuid from fixture where key=k $$;
create function pg_temp.cat(k text, reserve uuid default null) returns uuid language sql as $$ select id from public.categories where key=k and reserve_id=coalesce(reserve,pg_temp.r()) $$;
create function pg_temp.code(q text) returns text language plpgsql as $$ begin execute q; return null; exception when others then return sqlerrm; end $$;
create function pg_temp.act(action text, payload jsonb) returns jsonb language sql as $$ select public.mutate_reserve(gen_random_uuid(),pg_temp.r(),action,payload) $$;
grant execute on function pg_temp.r(text), pg_temp.cat(text,uuid), pg_temp.code(text), pg_temp.act(text,jsonb) to authenticated;

select ok(not has_table_privilege('authenticated','public.categories','INSERT'),'Categories are written only through actions');
select ok((select relrowsecurity from pg_class where oid='public.categories'::regclass),'RLS enabled on categories');
select ok(not exists(select 1 from information_schema.columns where table_schema='public' and table_name='products' and column_name='category'),'Hard-coded category column removed');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
insert into fixture values ('reserve',public.create_reserve(gen_random_uuid(),'Catégories'));
select is((select count(*) from public.categories where reserve_id=pg_temp.r()),18::bigint,'A new reserve gets the 18 default categories');
select is((select array_agg(key order by sort_order) from public.categories where reserve_id=pg_temp.r()),
  array['fruits-legumes','cremerie','viandes-poissons','surgeles','pain','feculents','legumineuses','conserves','sauces','epices','petit-dejeuner','patisserie','sucre','aperitif','boissons','alcools','hygiene','entretien'],'Default order');
select is((select count(*) from public.categories where reserve_id=pg_temp.r() and name is null),18::bigint,'Default categories keep their translated label until renamed');
select is(jsonb_array_length(public.get_reserve_snapshot(pg_temp.r())->'categories'),18,'Snapshot lists the categories');

insert into fixture values ('p',pg_temp.act('create_product',jsonb_build_object('id','00000000-0000-0000-0000-000000000101','name','Lentilles','category_id',pg_temp.cat('legumineuses'))));
select is((select category_id from public.products where id='00000000-0000-0000-0000-000000000101'),pg_temp.cat('legumineuses'),'Product stores its category');
select is(pg_temp.code($$select pg_temp.act('create_product','{"name":"Faux","category_id":"00000000-0000-0000-0000-000000000999"}')$$),'category_not_found','Unknown category refused');
insert into fixture values ('free',pg_temp.act('add_shopping',jsonb_build_object('name','Éponges','quantity',2,'category_id',pg_temp.cat('entretien'))));
select is((select category_id from public.shopping_items where name='Éponges'),pg_temp.cat('entretien'),'Free item stores its category');
select is(pg_temp.code($$select pg_temp.act('add_shopping',jsonb_build_object('product_id','00000000-0000-0000-0000-000000000101','quantity',1,'category_id',pg_temp.cat('entretien')))$$),'invalid_payload','A linked item takes its product category');

-- Create, rename, restore the default label.
insert into fixture values ('custom',pg_temp.act('create_category','{"name":"Animaux","icon":"paw-print"}'));
select is((select sort_order from public.categories where name='Animaux' and reserve_id=pg_temp.r()),18,'New category goes last');
select is(pg_temp.code($$select pg_temp.act('create_category','{"name":"animaux"}')$$),'category_name_taken','Names are unique regardless of case');
select is(pg_temp.code($$select pg_temp.act('create_category','{"name":"  "}')$$),'invalid_field','Blank name refused');
select is(pg_temp.code($$select pg_temp.act('update_category',jsonb_build_object('category_id',(select value->>'category_id' from fixture where key='custom')::uuid,'name',null))$$),'invalid_field','A custom category needs a name');
select lives_ok($$select pg_temp.act('update_category',jsonb_build_object('category_id',pg_temp.cat('boissons'),'name','Boissons fraîches'))$$,'Default category renamed');
select is((select name from public.categories where id=pg_temp.cat('boissons')),'Boissons fraîches','Renamed label stored');
select lives_ok($$select pg_temp.act('update_category',jsonb_build_object('category_id',pg_temp.cat('boissons'),'name',null))$$,'Default label restored');
select is((select name from public.categories where id=pg_temp.cat('boissons')),null,'Name cleared');

-- Reorder: the complete set, exactly once.
select is(pg_temp.code($$select pg_temp.act('reorder_categories',jsonb_build_object('order',jsonb_build_array(pg_temp.cat('sucre'))))$$),'invalid_order','Partial order refused');
insert into fixture values ('reordered',pg_temp.act('reorder_categories',jsonb_build_object('order',(select jsonb_agg(id order by sort_order desc) from public.categories where reserve_id=pg_temp.r()))));
select is((select sort_order from public.categories where id=pg_temp.cat('entretien')),1,'Order reversed');
select is((select jsonb_array_length(value->'changes'->'categories') from fixture where key='reordered'),19,'Reorder receipt carries every category');
select is((select array_agg(sort_order order by sort_order) from public.categories where reserve_id=pg_temp.r()),(select array_agg(n) from generate_series(0,18) n),'Positions stay contiguous');

-- Delete with replacement.
insert into fixture values ('deleted',pg_temp.act('delete_category',jsonb_build_object('category_id',pg_temp.cat('legumineuses'),'replacement_id',pg_temp.cat('conserves'))));
select is((select category_id from public.products where id='00000000-0000-0000-0000-000000000101'),pg_temp.cat('conserves'),'Products move to the replacement');
select is((select value->'changes'->'products'->0->>'category_id' from fixture where key='deleted'),pg_temp.cat('conserves')::text,'Receipt carries the moved product');
select ok((select value->'changes'->'removed'->'categories' ? (select value->>'category_id' from fixture where key='deleted') from fixture where key='deleted'),'Receipt lists the removed category');
select is((select array_agg(sort_order order by sort_order) from public.categories where reserve_id=pg_temp.r()),(select array_agg(n) from generate_series(0,17) n),'Positions closed after deletion');
select lives_ok($$select pg_temp.act('delete_category',jsonb_build_object('category_id',pg_temp.cat('entretien')))$$,'Delete without replacement');
select is((select category_id from public.shopping_items where name='Éponges'),null,'Free items fall back to no category');
reset role;

-- Isolation between households.
insert into fixture values ('foreign_category',to_jsonb(pg_temp.cat('conserves')));
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000003","role":"authenticated"}';
set local role authenticated;
insert into fixture values ('other',public.create_reserve(gen_random_uuid(),'Autre foyer'));
select is((select count(*) from public.categories),18::bigint,'Outsider sees only their own categories');
select is(pg_temp.code(format($$select public.mutate_reserve(gen_random_uuid(),%L,'create_product',jsonb_build_object('name','Propre','category_id',%L))$$,pg_temp.r('other'),(select id from public.categories where key='conserves'))),null,'Own category accepted');
select is(pg_temp.code(format($$select public.mutate_reserve(gen_random_uuid(),%L,'create_product',jsonb_build_object('name','Croisé','category_id',%L))$$,pg_temp.r('other'),(select value#>>'{}' from fixture where key='foreign_category'))),'category_not_found','A category of another household is refused');
reset role;
select * from finish();
rollback;
