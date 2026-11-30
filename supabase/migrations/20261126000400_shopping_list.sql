-- Phase 1 (refonte), step 5: threshold and optional target, a computed shopping list,
-- putting groceries away and grouped stock movements.
--
-- A product is "in alert" when minimum is set and quantity < minimum. Its automatic line
-- asks for coalesce(target, minimum) - quantity; that line is computed by the client from
-- the snapshot and never written. The only server state of automatic lines lives in
-- shopping_marks (checked, dismissed, quantity_offset), and it is erased in the same
-- transaction as the stock movement or threshold change that takes the product out of
-- alert. Scans and stock buttons no longer change manual shopping items.

alter table public.product_stock add column target integer check (target between 1 and 9999),
  add constraint product_stock_target_from_minimum check (target is null or (minimum is not null and target >= minimum));

create table public.shopping_marks (
  product_id uuid primary key,
  reserve_id uuid not null,
  checked boolean not null default false,
  dismissed boolean not null default false,
  -- Correction chosen by the household, relative to the automatic quantity, so the
  -- line keeps following the stock while the product stays in alert.
  quantity_offset integer not null default 0 check (quantity_offset between -9999 and 9999),
  version bigint not null default 1 check (version > 0),
  updated_at timestamptz not null default now(),
  foreign key (reserve_id,product_id) references public.products(reserve_id,id) on delete cascade,
  check (not (checked and dismissed))
);
create index shopping_marks_by_reserve on public.shopping_marks(reserve_id);
alter table public.shopping_marks enable row level security;
revoke all on public.shopping_marks from public,anon,authenticated,service_role;
grant select on public.shopping_marks to authenticated;
create policy member_read on public.shopping_marks for select to authenticated using (private.is_member(reserve_id));

create function private.in_alert(p_stock public.product_stock) returns boolean language sql immutable set search_path = '' as $$
  select p_stock.minimum is not null and p_stock.quantity < p_stock.minimum;
$$;
create function private.auto_quantity(p_stock public.product_stock) returns integer language sql immutable set search_path = '' as $$
  select case when private.in_alert(p_stock) then coalesce(p_stock.target,p_stock.minimum) - p_stock.quantity else 0 end;
$$;
-- Marks only exist while their product is in alert.
create function private.settle_marks(p_reserve uuid, p_product uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.shopping_marks m using public.product_stock s
    where m.reserve_id = p_reserve and m.product_id = p_product and s.product_id = p_product and not private.in_alert(s);
$$;

-- Scans and stock movements: no shopping side effect -----------------------------------
create or replace function private.apply_stock_delta(p_reserve uuid, p_product uuid, p_delta integer) returns public.product_stock
language plpgsql security definer set search_path = '' as $$
declare v_stock public.product_stock;
begin
  select * into v_stock from public.product_stock where product_id = p_product and reserve_id = p_reserve for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  if v_stock.quantity + p_delta < 0 then perform private.fail('23514','stock_insufficient'); end if;
  if v_stock.quantity + p_delta > 9999 then perform private.fail('23514','stock_limit'); end if;
  update public.product_stock set quantity = quantity+p_delta,version = version+1,updated_at = clock_timestamp()
    where product_id = p_product returning * into v_stock;
  update public.products set updated_at = clock_timestamp() where id = p_product;
  perform private.settle_marks(p_reserve,p_product);
  return v_stock;
end $$;

create or replace function private.move_stock(p_reserve public.reserves, p_request uuid, p_payload jsonb, p_scan boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_delta integer; v_stock public.product_stock; v_response jsonb := '{}'::jsonb;
begin
  perform private.validate_keys(p_payload,array['product_id','delta']);
  v_id := (p_payload->>'product_id')::uuid;
  v_delta := (p_payload->>'delta')::integer;
  if v_delta is null or v_delta = 0 or v_delta not between -9999 and 9999 then perform private.fail('22023','invalid_quantity'); end if;
  v_stock := private.apply_stock_delta(p_reserve.id,v_id,v_delta);
  if p_scan then
    insert into private.scan_operations(id,reserve_id,product_id,actor_id,mode,quantity,last_revision,last_stock_version)
      values (p_request,p_reserve.id,v_id,auth.uid(),case when v_delta > 0 then 1 else -1 end,abs(v_delta),p_reserve.revision+1,v_stock.version);
    v_response := jsonb_build_object('scan_id',p_request,'scan_version',1,'processed',abs(v_delta));
  end if;
  return private.result(v_response || jsonb_build_object('product_id',v_id,'stock',v_stock.quantity,'stock_version',v_stock.version),
    jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

create or replace function private.correct_scan(p_reserve public.reserves, p_payload jsonb, p_undo boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_scan private.scan_operations; v_id uuid; v_stock public.product_stock; v_total integer;
begin
  perform private.validate_keys(p_payload,case when p_undo then array['scan_id','expected_version'] else array['scan_id','expected_version','quantity'] end);
  select * into v_scan from private.scan_operations where id = (p_payload->>'scan_id')::uuid and reserve_id = p_reserve.id and actor_id = auth.uid() for update;
  if not found then perform private.fail('42501','scan_forbidden'); end if;
  if v_scan.cancelled or v_scan.version is distinct from (p_payload->>'expected_version')::bigint or v_scan.last_revision <> p_reserve.revision then
    perform private.conflict('scan_stale');
  end if;
  v_id := v_scan.product_id;
  select * into v_stock from public.product_stock where product_id = v_id and reserve_id = p_reserve.id for update;
  if not found or v_stock.version <> v_scan.last_stock_version then perform private.conflict('scan_stale'); end if;
  v_total := case when p_undo then 0 else (p_payload->>'quantity')::integer end;
  if v_total is null or (not p_undo and v_total not between 1 and 9999) then perform private.fail('22023','invalid_quantity'); end if;
  if v_total = v_scan.quantity then
    return private.result(jsonb_build_object('unchanged',true,'scan_id',v_scan.id,'scan_version',v_scan.version,'processed',v_total,'product_id',v_id,'stock',v_stock.quantity),
      jsonb_build_object('products',jsonb_build_array(v_id)));
  end if;
  v_stock := private.apply_stock_delta(p_reserve.id,v_id,v_scan.mode*(v_total-v_scan.quantity));
  update private.scan_operations set quantity = v_total,version = version+1,cancelled = p_undo,last_revision = p_reserve.revision+1,
    last_stock_version = v_stock.version where id = v_scan.id returning * into v_scan;
  return private.result(jsonb_build_object('scan_id',v_scan.id,'scan_version',v_scan.version,'processed',v_total,'product_id',v_id,'stock',v_stock.quantity,'stock_version',v_stock.version,'cancelled',v_scan.cancelled),
    jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;
drop function private.linked_shopping_ids(uuid,uuid);
drop function private.apply_scan_shopping(uuid,jsonb,integer);
drop function private.shopping_snapshot(uuid,uuid);
-- Scans recorded before this migration also changed manual shopping, which the new
-- correction no longer restores: they can no longer be corrected or undone.
update private.scan_operations set cancelled = true where not cancelled;
alter table private.scan_operations drop column shopping_before, drop column shopping_after;
update public.reserves set revision = revision + 1, updated_at = now();

-- Row views and receipts ---------------------------------------------------------------
create or replace function private.product_rows(p_reserve uuid, p_ids uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('quantity',s.quantity,'minimum',s.minimum,'target',s.target,'stock_version',s.version) order by p.name,p.id),'[]'::jsonb)
  from public.products p join public.product_stock s on s.product_id = p.id and s.reserve_id = p.reserve_id
  where p.reserve_id = p_reserve and (p_ids is null or p.id = any(p_ids));
$$;
create function private.mark_rows(p_reserve uuid, p_products uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(m) order by m.product_id),'[]'::jsonb)
  from public.shopping_marks m where m.reserve_id = p_reserve and (p_products is null or m.product_id = any(p_products));
$$;
-- For every product listed in changes.products, changes.marks holds exactly its mark
-- (no entry: the product has no mark any more).
create or replace function private.changes(p_reserve uuid, p_touched jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'products', private.product_rows(p_reserve, private.uuids(p_touched->'products')),
    'marks', private.mark_rows(p_reserve, private.uuids(p_touched->'products')),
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
    'marks',private.mark_rows(r.id,null),
    'shopping',private.shopping_rows(r.id,null)
  ) from public.reserves r where r.id = p_reserve_id;
$$;

-- Catalogue: target, and marks settled when the threshold changes ---------------------
create or replace function private.act_create_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_initial integer; v_constraint text;
begin
  perform private.validate_keys(p_payload,array['id','name','barcode','brand','size','unit','category_id','off_barcode','off_image_url','initial_quantity','minimum','target']);
  v_id := coalesce((p_payload->>'id')::uuid,gen_random_uuid());
  v_initial := coalesce((p_payload->>'initial_quantity')::integer,0);
  begin
    insert into public.products(id,reserve_id,name,barcode,brand,size,unit,category_id,off_barcode,off_image_url) values (
      v_id,p_reserve.id,btrim(p_payload->>'name'),nullif(btrim(p_payload->>'barcode'),''),nullif(btrim(p_payload->>'brand'),''),
      (p_payload->>'size')::numeric,p_payload->>'unit',(p_payload->>'category_id')::uuid,p_payload->>'off_barcode',p_payload->>'off_image_url');
    insert into public.product_stock(product_id,reserve_id,quantity,minimum,target)
      values (v_id,p_reserve.id,v_initial,(p_payload->>'minimum')::integer,(p_payload->>'target')::integer);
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
  perform private.validate_keys(p_payload,array['product_id','name','barcode','brand','size','unit','category_id','off_barcode','off_image_url','minimum','target']);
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
    if p_payload ? 'minimum' or p_payload ? 'target' then
      update public.product_stock set
        minimum = case when p_payload ? 'minimum' then (p_payload->>'minimum')::integer else minimum end,
        -- Removing the threshold also removes the target that depends on it.
        target = case when p_payload ? 'target' then (p_payload->>'target')::integer
                      when p_payload ? 'minimum' and p_payload->>'minimum' is null then null else target end,
        version = version+1,updated_at = clock_timestamp() where product_id = v_id;
      perform private.settle_marks(p_reserve.id,v_id);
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

-- Shopping: one line per product --------------------------------------------------------
-- A product in alert without any manual linked item is shown as its automatic line;
-- adding it by hand corrects that line instead of creating a second one. Otherwise the
-- manual behaviour is unchanged (a manual linked line wins over the automatic one).
create or replace function private.act_add_shopping(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_link uuid; v_total integer; v_product public.products; v_stock public.product_stock;
  v_item public.shopping_items; v_mark public.shopping_marks; v_id uuid;
begin
  perform private.validate_keys(p_payload,array['id','product_id','name','quantity','category_id']);
  v_link := (p_payload->>'product_id')::uuid;
  v_total := (p_payload->>'quantity')::integer;
  if v_total is null or v_total not between 1 and 9999 then perform private.fail('22023','invalid_quantity'); end if;
  if v_link is not null then
    if p_payload->>'category_id' is not null then perform private.fail('22023','invalid_payload'); end if;
    select * into v_product from public.products where id = v_link and reserve_id = p_reserve.id;
    if not found then perform private.fail('P0002','product_not_found'); end if;
    select * into v_stock from public.product_stock where product_id = v_link for update;
    if private.in_alert(v_stock) and not exists(select 1 from public.shopping_items where reserve_id = p_reserve.id and product_id = v_link) then
      select * into v_mark from public.shopping_marks where product_id = v_link for update;
      insert into public.shopping_marks(product_id,reserve_id,quantity_offset)
        values (v_link,p_reserve.id,least(9999,v_total))
        on conflict (product_id) do update set
          checked = false,
          dismissed = false,
          -- A dismissed line comes back with exactly the added quantity.
          quantity_offset = case when shopping_marks.dismissed then v_total - private.auto_quantity(v_stock)
                                 else least(9999,shopping_marks.quantity_offset + v_total) end,
          version = shopping_marks.version + 1,
          updated_at = clock_timestamp();
      return private.result(jsonb_build_object('product_id',v_link),jsonb_build_object('products',jsonb_build_array(v_link)));
    end if;
    select * into v_item from public.shopping_items where reserve_id = p_reserve.id and product_id = v_link and not checked for update;
  end if;
  begin
    if v_item.id is not null then
      update public.shopping_items set quantity = quantity+v_total,version = version+1,updated_at = clock_timestamp() where id = v_item.id returning id into v_id;
    else
      v_id := coalesce((p_payload->>'id')::uuid,gen_random_uuid());
      -- A manual linked line is the product's only line: no automatic state survives it.
      if v_link is not null then delete from public.shopping_marks where product_id = v_link; end if;
      insert into public.shopping_items(id,reserve_id,product_id,name,quantity,category_id)
        values (v_id,p_reserve.id,v_link,case when v_link is null then btrim(p_payload->>'name') else v_product.name end,v_total,(p_payload->>'category_id')::uuid);
    end if;
  exception
    when foreign_key_violation then perform private.fail('P0002','category_not_found');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('shopping_id',v_id),jsonb_build_object('shopping',jsonb_build_array(v_id)));
end $$;

-- Check, dismiss or correct an automatic line. quantity is the wanted total; the server
-- keeps it as an offset from the automatic quantity.
create function private.act_mark_shopping(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_stock public.product_stock; v_mark public.shopping_marks;
  v_checked boolean; v_dismissed boolean; v_offset integer; v_quantity integer;
begin
  perform private.validate_keys(p_payload,array['product_id','checked','dismissed','quantity']);
  v_id := (p_payload->>'product_id')::uuid;
  select * into v_stock from public.product_stock where product_id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  if not private.in_alert(v_stock) then perform private.conflict('not_in_alert'); end if;
  if exists(select 1 from public.shopping_items where reserve_id = p_reserve.id and product_id = v_id) then
    perform private.conflict('manual_line');
  end if;
  select * into v_mark from public.shopping_marks where product_id = v_id for update;
  v_checked := coalesce((p_payload->>'checked')::boolean,v_mark.checked,false);
  v_dismissed := coalesce((p_payload->>'dismissed')::boolean,v_mark.dismissed,false);
  if (p_payload->>'dismissed')::boolean then v_checked := false; end if;
  if (p_payload->>'checked')::boolean then v_dismissed := false; end if;
  v_offset := coalesce(v_mark.quantity_offset,0);
  if p_payload ? 'quantity' then
    v_quantity := (p_payload->>'quantity')::integer;
    if v_quantity is null or v_quantity not between 1 and 9999 then perform private.fail('22023','invalid_quantity'); end if;
    v_offset := v_quantity - private.auto_quantity(v_stock);
  end if;
  if not v_checked and not v_dismissed and v_offset = 0 then
    delete from public.shopping_marks where product_id = v_id;
  else
    insert into public.shopping_marks(product_id,reserve_id,checked,dismissed,quantity_offset)
      values (v_id,p_reserve.id,v_checked,v_dismissed,v_offset)
      on conflict (product_id) do update set checked = excluded.checked, dismissed = excluded.dismissed,
        quantity_offset = excluded.quantity_offset, version = shopping_marks.version + 1, updated_at = clock_timestamp();
  end if;
  return private.result(jsonb_build_object('product_id',v_id),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

-- Remove every checked line: manual items and automatic marks. Never touches stock.
create function private.act_clear_checked(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_items jsonb; v_products jsonb;
begin
  perform private.validate_keys(p_payload,array[]::text[]);
  with gone as (delete from public.shopping_items where reserve_id = p_reserve.id and checked returning id)
  select coalesce(jsonb_agg(id),'[]'::jsonb) into v_items from gone;
  with gone as (delete from public.shopping_marks where reserve_id = p_reserve.id and checked returning product_id)
  select coalesce(jsonb_agg(product_id),'[]'::jsonb) into v_products from gone;
  return private.result(jsonb_build_object('cleared',jsonb_array_length(v_items)+jsonb_array_length(v_products)),
    jsonb_build_object('removed_shopping',v_items,'products',v_products));
end $$;

-- Grouped stock movements ----------------------------------------------------------------
create function private.stock_entries(p_entries jsonb, p_field text, p_positive boolean) returns table(product_id uuid, delta integer)
language plpgsql stable set search_path = '' as $$
declare v jsonb; v_seen uuid[] := '{}'; v_id uuid; v_delta integer;
begin
  if jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) > 200 then perform private.fail('22023','invalid_payload'); end if;
  for v in select value from jsonb_array_elements(p_entries) loop
    perform private.validate_keys(v,array['product_id',p_field]);
    v_id := (v->>'product_id')::uuid;
    v_delta := (v->>p_field)::integer;
    if v_id is null or v_id = any(v_seen) then perform private.fail('22023','invalid_payload'); end if;
    if v_delta is null or v_delta = 0 or v_delta not between -9999 and 9999 or (p_positive and v_delta < 0) then
      perform private.fail('22023','invalid_quantity');
    end if;
    v_seen := v_seen || v_id;
    product_id := v_id; delta := v_delta;
    return next;
  end loop;
end $$;

-- payload: deltas [{product_id, delta}], all applied or none, one revision.
create function private.act_stock_batch(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e record; v_products jsonb := '[]'::jsonb;
begin
  perform private.validate_keys(p_payload,array['deltas']);
  if p_payload->'deltas' is null or jsonb_array_length(p_payload->'deltas') = 0 then perform private.fail('22023','invalid_payload'); end if;
  for e in select * from private.stock_entries(p_payload->'deltas','delta',false) order by product_id loop
    perform private.apply_stock_delta(p_reserve.id,e.product_id,e.delta);
    v_products := v_products || to_jsonb(e.product_id);
  end loop;
  return private.result(jsonb_build_object('moved',jsonb_array_length(v_products)),jsonb_build_object('products',v_products));
end $$;

-- "Ranger les courses": the confirmed quantities enter the stock and the listed cart lines
-- (manual item ids, automatic marks by product id) leave the list, in one transaction.
create function private.act_put_away(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e record; v_products jsonb := '[]'::jsonb; v_items uuid[]; v_marks uuid[];
begin
  perform private.validate_keys(p_payload,array['entries','items','marks']);
  if jsonb_typeof(coalesce(p_payload->'items','[]')) <> 'array' or jsonb_typeof(coalesce(p_payload->'marks','[]')) <> 'array'
     or jsonb_array_length(coalesce(p_payload->'items','[]')) > 200 or jsonb_array_length(coalesce(p_payload->'marks','[]')) > 200 then
    perform private.fail('22023','invalid_payload');
  end if;
  v_items := private.uuids(p_payload->'items');
  v_marks := private.uuids(p_payload->'marks');
  if (select count(*) from public.shopping_items where reserve_id = p_reserve.id and id = any(v_items)) <> cardinality(v_items) then
    perform private.fail('P0002','shopping_not_found');
  end if;
  for e in select * from private.stock_entries(coalesce(p_payload->'entries','[]'),'quantity',true) order by product_id loop
    perform private.apply_stock_delta(p_reserve.id,e.product_id,e.delta);
    v_products := v_products || to_jsonb(e.product_id);
  end loop;
  delete from public.shopping_items where reserve_id = p_reserve.id and id = any(v_items);
  delete from public.shopping_marks where reserve_id = p_reserve.id and product_id = any(v_marks);
  return private.result(jsonb_build_object('stored',jsonb_array_length(v_products)),
    jsonb_build_object('products',v_products || to_jsonb(v_marks),'removed_shopping',to_jsonb(v_items)));
end $$;

revoke all on all functions in schema private from public,anon,authenticated,service_role;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.product_rows(uuid,uuid[]), private.shopping_rows(uuid,uuid[]), private.category_rows(uuid,uuid[]), private.mark_rows(uuid,uuid[]) to authenticated;
notify pgrst, 'reload schema';
