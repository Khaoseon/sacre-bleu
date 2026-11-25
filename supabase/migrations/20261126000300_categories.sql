-- Phase 1 (refonte), step 4: one category taxonomy per reserve, ordered and adjustable,
-- shared by products and free shopping items. Replaces the five hard-coded values.

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  reserve_id uuid not null references public.reserves(id) on delete cascade,
  -- Stable identifier of a default category: the client shows its translated label
  -- until the household renames it (name). User-created categories have no key.
  key text check (key ~ '^[a-z][a-z-]{1,39}$'),
  name text check (name is null or (name = btrim(name) and length(name) between 1 and 40)),
  icon text not null check (icon ~ '^[a-z][a-z0-9-]{0,39}$'),
  sort_order integer not null check (sort_order between 0 and 999),
  updated_at timestamptz not null default now(),
  check (key is not null or name is not null),
  unique (reserve_id,id),
  unique (reserve_id,key),
  constraint categories_reserve_sort_order unique (reserve_id,sort_order) deferrable initially deferred
);
create unique index categories_reserve_name on public.categories(reserve_id,lower(name)) where name is not null;
alter table public.categories enable row level security;
revoke all on public.categories from public,anon,authenticated,service_role;
grant select on public.categories to authenticated;
create policy member_read on public.categories for select to authenticated using (private.is_member(reserve_id));

-- Default list, in display order.
create function private.default_categories() returns table(key text, icon text, sort_order integer)
language sql immutable set search_path = '' as $$
  select v.key, v.icon, (v.n - 1)::integer from (values
    (1,'fruits-legumes','apple'),
    (2,'cremerie','milk'),
    (3,'viandes-poissons','fish'),
    (4,'surgeles','snowflake'),
    (5,'pain','croissant'),
    (6,'feculents','wheat'),
    (7,'legumineuses','bean'),
    (8,'conserves','soup'),
    (9,'sauces','chef-hat'),
    (10,'epices','leaf'),
    (11,'petit-dejeuner','coffee'),
    (12,'patisserie','cake-slice'),
    (13,'sucre','cookie'),
    (14,'aperitif','popcorn'),
    (15,'boissons','cup-soda'),
    (16,'alcools','wine'),
    (17,'hygiene','bath'),
    (18,'entretien','spray-can')
  ) as v(n,key,icon);
$$;
create function private.seed_categories() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.categories(reserve_id,key,icon,sort_order)
    select new.id,d.key,d.icon,d.sort_order from private.default_categories() d;
  return new;
end $$;
create trigger seed_categories after insert on public.reserves for each row execute function private.seed_categories();
insert into public.categories(reserve_id,key,icon,sort_order)
  select r.id,d.key,d.icon,d.sort_order from public.reserves r cross join private.default_categories() d;

-- Products and free shopping items point to a category of their own reserve.
alter table public.products add column category_id uuid,
  add constraint products_category foreign key (reserve_id,category_id)
    references public.categories(reserve_id,id) on delete set null (category_id);
alter table public.shopping_items add column category_id uuid,
  add constraint shopping_items_category foreign key (reserve_id,category_id)
    references public.categories(reserve_id,id) on delete set null (category_id),
  -- A linked item takes its product's category.
  add constraint shopping_items_category_free check (product_id is null or category_id is null);
create index products_by_category on public.products(reserve_id,category_id);
create index shopping_by_category on public.shopping_items(reserve_id,category_id);

-- The five former values. Épicerie and Autres become "no category" (shown last).
update public.products p set category_id = c.id
  from public.categories c
  where c.reserve_id = p.reserve_id
    and c.key = case p.category when 'Féculents' then 'feculents' when 'Conserves' then 'conserves' when 'Légumineuses' then 'legumineuses' end;
alter table public.products drop column category;
-- The snapshot shape and product rows changed: clients holding a revision must reload.
update public.reserves set revision = revision + 1, updated_at = now();

-- Row view and receipts --------------------------------------------------------------
create function private.category_rows(p_reserve uuid, p_ids uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(c) order by c.sort_order),'[]'::jsonb)
  from public.categories c where c.reserve_id = p_reserve and (p_ids is null or c.id = any(p_ids));
$$;
create or replace function private.changes(p_reserve uuid, p_touched jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'products', private.product_rows(p_reserve, private.uuids(p_touched->'products')),
    'shopping', private.shopping_rows(p_reserve, private.uuids(p_touched->'shopping')),
    'categories', private.category_rows(p_reserve, private.uuids(p_touched->'categories')),
    'removed', jsonb_build_object(
      'products', to_jsonb(private.uuids(p_touched->'removed_products')),
      'shopping', to_jsonb(private.uuids(p_touched->'removed_shopping')),
      'categories', to_jsonb(private.uuids(p_touched->'removed_categories'))));
$$;
create or replace function public.get_reserve_snapshot(p_reserve_id uuid) returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'reserve',to_jsonb(r),
    'members',(select coalesce(jsonb_agg(to_jsonb(m) order by m.joined_at),'[]'::jsonb) from public.reserve_members m where m.reserve_id = r.id),
    'categories',private.category_rows(r.id,null),
    'products',private.product_rows(r.id,null),
    'shopping',private.shopping_rows(r.id,null)
  ) from public.reserves r where r.id = p_reserve_id;
$$;

-- Catalogue and shopping actions take category_id -------------------------------------
create or replace function private.act_create_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_initial integer; v_constraint text;
begin
  perform private.validate_keys(p_payload,array['id','name','barcode','brand','size','unit','category_id','off_barcode','off_image_url','initial_quantity','minimum']);
  v_id := coalesce((p_payload->>'id')::uuid,gen_random_uuid());
  v_initial := coalesce((p_payload->>'initial_quantity')::integer,0);
  begin
    insert into public.products(id,reserve_id,name,barcode,brand,size,unit,category_id,off_barcode,off_image_url) values (
      v_id,p_reserve.id,btrim(p_payload->>'name'),nullif(btrim(p_payload->>'barcode'),''),nullif(btrim(p_payload->>'brand'),''),
      (p_payload->>'size')::numeric,p_payload->>'unit',(p_payload->>'category_id')::uuid,p_payload->>'off_barcode',p_payload->>'off_image_url');
    insert into public.product_stock(product_id,reserve_id,quantity,minimum) values (v_id,p_reserve.id,v_initial,(p_payload->>'minimum')::integer);
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'products_reserve_id_barcode_key' then perform private.fail('23505','barcode_taken'); end if;
      perform private.fail('23505','already_exists');
    when foreign_key_violation then perform private.fail('P0002','category_not_found');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('product_id',v_id,'stock',v_initial),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

create or replace function private.act_update_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_constraint text;
begin
  perform private.validate_keys(p_payload,array['product_id','name','barcode','brand','size','unit','category_id','off_barcode','off_image_url','minimum']);
  v_id := (p_payload->>'product_id')::uuid;
  perform 1 from public.products where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  begin
    update public.products set
      name = case when p_payload ? 'name' then btrim(p_payload->>'name') else name end,
      barcode = case when p_payload ? 'barcode' then nullif(btrim(p_payload->>'barcode'),'') else barcode end,
      brand = case when p_payload ? 'brand' then nullif(btrim(p_payload->>'brand'),'') else brand end,
      size = case when p_payload ? 'size' then (p_payload->>'size')::numeric else size end,
      unit = case when p_payload ? 'unit' then p_payload->>'unit' else unit end,
      category_id = case when p_payload ? 'category_id' then (p_payload->>'category_id')::uuid else category_id end,
      off_barcode = case when p_payload ? 'off_barcode' then p_payload->>'off_barcode' else off_barcode end,
      off_image_url = case when p_payload ? 'off_image_url' then p_payload->>'off_image_url' else off_image_url end,
      updated_at = clock_timestamp()
      where id = v_id;
    if p_payload ? 'minimum' then
      update public.product_stock set minimum = (p_payload->>'minimum')::integer,version = version+1,updated_at = clock_timestamp() where product_id = v_id;
    end if;
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'products_reserve_id_barcode_key' then perform private.fail('23505','barcode_taken'); end if;
      perform private.fail('23505','already_exists');
    when foreign_key_violation then perform private.fail('P0002','category_not_found');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('product_id',v_id),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

create or replace function private.act_add_shopping(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_link uuid; v_total integer; v_product public.products; v_item public.shopping_items; v_id uuid;
begin
  perform private.validate_keys(p_payload,array['id','product_id','name','quantity','category_id']);
  v_link := (p_payload->>'product_id')::uuid;
  v_total := (p_payload->>'quantity')::integer;
  if v_total is null or v_total not between 1 and 9999 then perform private.fail('22023','invalid_quantity'); end if;
  if v_link is not null then
    if p_payload->>'category_id' is not null then perform private.fail('22023','invalid_payload'); end if;
    select * into v_product from public.products where id = v_link and reserve_id = p_reserve.id;
    if not found then perform private.fail('P0002','product_not_found'); end if;
    select * into v_item from public.shopping_items where reserve_id = p_reserve.id and product_id = v_link and not checked for update;
  end if;
  begin
    if v_item.id is not null then
      update public.shopping_items set quantity = quantity+v_total,version = version+1,updated_at = clock_timestamp() where id = v_item.id returning id into v_id;
    else
      v_id := coalesce((p_payload->>'id')::uuid,gen_random_uuid());
      insert into public.shopping_items(id,reserve_id,product_id,name,quantity,category_id)
        values (v_id,p_reserve.id,v_link,case when v_link is null then btrim(p_payload->>'name') else v_product.name end,v_total,(p_payload->>'category_id')::uuid);
    end if;
  exception
    when foreign_key_violation then perform private.fail('P0002','category_not_found');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('shopping_id',v_id),jsonb_build_object('shopping',jsonb_build_array(v_id)));
end $$;

create or replace function private.act_update_shopping(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_item public.shopping_items; v_total integer; v_checked boolean;
begin
  perform private.validate_keys(p_payload,array['shopping_id','name','quantity','checked','category_id']);
  v_id := (p_payload->>'shopping_id')::uuid;
  select * into v_item from public.shopping_items where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','shopping_not_found'); end if;
  v_total := case when p_payload ? 'quantity' then (p_payload->>'quantity')::integer else v_item.quantity end;
  v_checked := case when p_payload ? 'checked' then (p_payload->>'checked')::boolean when p_payload ? 'quantity' then false else v_item.checked end;
  if not v_checked and v_total = 0 and not (p_payload ? 'quantity') then v_total := 1; end if;
  begin
    update public.shopping_items set name = case when p_payload ? 'name' then btrim(p_payload->>'name') else name end,
      category_id = case when p_payload ? 'category_id' then (p_payload->>'category_id')::uuid else category_id end,
      quantity = v_total,checked = v_checked,version = version+1,updated_at = clock_timestamp() where id = v_id;
  exception
    when unique_violation then perform private.fail('23505','already_exists');
    when foreign_key_violation then perform private.fail('P0002','category_not_found');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('shopping_id',v_id),jsonb_build_object('shopping',jsonb_build_array(v_id)));
end $$;

-- Category actions -------------------------------------------------------------------
create function private.all_category_ids(p_reserve uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(id order by sort_order),'[]'::jsonb) from public.categories where reserve_id = p_reserve;
$$;

create function private.act_create_category(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.validate_keys(p_payload,array['id','name','icon']);
  if (select count(*) from public.categories where reserve_id = p_reserve.id) >= 60 then perform private.fail('23514','category_limit'); end if;
  v_id := coalesce((p_payload->>'id')::uuid,gen_random_uuid());
  begin
    insert into public.categories(id,reserve_id,name,icon,sort_order)
      values (v_id,p_reserve.id,btrim(p_payload->>'name'),coalesce(p_payload->>'icon','package'),
        (select coalesce(max(sort_order)+1,0) from public.categories where reserve_id = p_reserve.id));
  exception
    when unique_violation then perform private.fail('23505','category_name_taken');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('category_id',v_id),jsonb_build_object('categories',jsonb_build_array(v_id)));
end $$;

-- name null gives a default category its translated label back.
create function private.act_update_category(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.validate_keys(p_payload,array['category_id','name','icon']);
  v_id := (p_payload->>'category_id')::uuid;
  perform 1 from public.categories where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','category_not_found'); end if;
  begin
    update public.categories set
      name = case when p_payload ? 'name' then btrim(p_payload->>'name') else name end,
      icon = case when p_payload ? 'icon' then p_payload->>'icon' else icon end,
      updated_at = clock_timestamp()
      where id = v_id;
  exception
    when unique_violation then perform private.fail('23505','category_name_taken');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('category_id',v_id),jsonb_build_object('categories',jsonb_build_array(v_id)));
end $$;

-- order: every category id of the reserve, exactly once, in the new display order.
create function private.act_reorder_categories(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_order uuid[];
begin
  perform private.validate_keys(p_payload,array['order']);
  if jsonb_typeof(p_payload->'order') <> 'array' then perform private.fail('22023','invalid_payload'); end if;
  v_order := array(select value::uuid from jsonb_array_elements_text(p_payload->'order') value);
  if cardinality(v_order) <> (select count(*) from public.categories where reserve_id = p_reserve.id)
     or cardinality(v_order) <> (select count(distinct x) from unnest(v_order) x)
     or exists(select 1 from unnest(v_order) x where not exists(select 1 from public.categories c where c.id = x and c.reserve_id = p_reserve.id)) then
    perform private.fail('22023','invalid_order');
  end if;
  update public.categories c set sort_order = o.n - 1, updated_at = clock_timestamp()
    from unnest(v_order) with ordinality as o(id,n)
    where c.id = o.id and c.reserve_id = p_reserve.id and c.sort_order is distinct from o.n - 1;
  return private.result('{}'::jsonb,jsonb_build_object('categories',private.all_category_ids(p_reserve.id)));
end $$;

-- Products and free items of the deleted category move to replacement_id (or to none).
create function private.act_delete_category(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_replacement uuid; v_products jsonb; v_shopping jsonb;
begin
  perform private.validate_keys(p_payload,array['category_id','replacement_id']);
  v_id := (p_payload->>'category_id')::uuid;
  v_replacement := (p_payload->>'replacement_id')::uuid;
  perform 1 from public.categories where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','category_not_found'); end if;
  if v_replacement is not null and (v_replacement = v_id or not exists(select 1 from public.categories where id = v_replacement and reserve_id = p_reserve.id)) then
    perform private.fail('P0002','category_not_found');
  end if;
  with moved as (update public.products set category_id = v_replacement, updated_at = clock_timestamp()
    where reserve_id = p_reserve.id and category_id = v_id returning id)
  select coalesce(jsonb_agg(id),'[]'::jsonb) into v_products from moved;
  with moved as (update public.shopping_items set category_id = v_replacement, version = version+1, updated_at = clock_timestamp()
    where reserve_id = p_reserve.id and category_id = v_id returning id)
  select coalesce(jsonb_agg(id),'[]'::jsonb) into v_shopping from moved;
  delete from public.categories where id = v_id;
  -- Close the gap so positions stay 0..n-1.
  update public.categories c set sort_order = o.n - 1, updated_at = clock_timestamp()
    from (select id, row_number() over (order by sort_order) as n from public.categories where reserve_id = p_reserve.id) o
    where c.id = o.id and c.sort_order <> o.n - 1;
  return private.result(jsonb_build_object('category_id',v_id,'deleted',true),
    jsonb_build_object('products',v_products,'shopping',v_shopping,'removed_categories',jsonb_build_array(v_id),
      'categories',private.all_category_ids(p_reserve.id)));
end $$;

revoke all on all functions in schema private from public,anon,authenticated,service_role;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.product_rows(uuid,uuid[]), private.shopping_rows(uuid,uuid[]), private.category_rows(uuid,uuid[]) to authenticated;
notify pgrst, 'reload schema';
