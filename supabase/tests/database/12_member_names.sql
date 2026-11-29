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
 ('00000000-0000-0000-0000-000000000002','member@example.test',now(),false),
 ('00000000-0000-0000-0000-000000000003','outsider@example.test',now(),false);
create temporary table fixture(key text primary key,value jsonb);
grant all on fixture to authenticated,anon;
create function pg_temp.r() returns uuid language sql as $$ select (value->>'reserve_id')::uuid from fixture where key='reserve' $$;
create function pg_temp.code(q text) returns text language plpgsql as $$ begin execute q; return null; exception when others then return sqlerrm; end $$;
create function pg_temp.act(action text, payload jsonb, request uuid default gen_random_uuid()) returns jsonb language sql as $$ select public.mutate_reserve(request,pg_temp.r(),action,payload) $$;
create function pg_temp.name(member text) returns text language sql as $$ select display_name from public.reserve_members where user_id = member::uuid $$;
create function pg_temp.got(k text) returns jsonb language sql as $$ select value from fixture where key = k $$;
grant execute on function pg_temp.r(), pg_temp.code(text), pg_temp.act(text,jsonb,uuid), pg_temp.name(text), pg_temp.got(text) to authenticated;

select has_column('public','reserve_members','display_name','Members have a first name');
select ok(not has_table_privilege('authenticated','public.reserve_members','UPDATE'),'Names are written only through actions');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}';
set local role authenticated;
insert into fixture values ('reserve',public.create_reserve(gen_random_uuid(),'Noms'));
reset role;
select private.add_member(pg_temp.r(),'member@example.test');
set local role authenticated;

insert into fixture values ('named',pg_temp.act('set_member_name','{"name":"  Léa "}'));
select is(pg_temp.name('00000000-0000-0000-0000-000000000001'),'Léa','Own name, trimmed');
select is(pg_temp.name('00000000-0000-0000-0000-000000000002'),null,'The other member is untouched');
select is(jsonb_array_length(pg_temp.got('named')->'changes'->'members'),2,'Receipt carries every member row');
select ok(pg_temp.got('named')->'changes'->'members' @> '[{"display_name":"Léa"}]','… with the new name');
select is(pg_temp.code($$select pg_temp.act('set_member_name',jsonb_build_object('name',repeat('x',41)))$$),'invalid_field','At most 40 characters');
select is(pg_temp.code($$select pg_temp.act('set_member_name','{"name":3}')$$),'invalid_payload','A name is text');
select is(pg_temp.code($$select pg_temp.act('set_member_name','{}')$$),'invalid_payload','The name is required (null removes it)');
select is(pg_temp.code($$select pg_temp.act('set_member_name','{"name":"Léa","user_id":"00000000-0000-0000-0000-000000000002"}')$$),'invalid_payload','Nobody names someone else');
select lives_ok($$select pg_temp.act('set_member_name','{"name":" "}')$$,'A blank name removes it');
select is(pg_temp.name('00000000-0000-0000-0000-000000000001'),null,'Removed');
select is((select public.get_reserve_snapshot(pg_temp.r())->'members'->0 ? 'display_name'),true,'The snapshot carries names');

reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000002","role":"authenticated"}';
set local role authenticated;
select lives_ok($$select pg_temp.act('set_member_name','{"name":"Sam"}')$$,'The member names themself');
select is(pg_temp.name('00000000-0000-0000-0000-000000000002'),'Sam','Own row only');

reset role;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000003","role":"authenticated"}';
set local role authenticated;
select is(pg_temp.code($$select pg_temp.act('set_member_name','{"name":"Intrus"}')$$),'reserve_forbidden','An outsider cannot write');
select is((select count(*) from public.reserve_members),0::bigint,'Nor read names');

select * from finish();
rollback;
