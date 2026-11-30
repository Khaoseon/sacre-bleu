-- Phase 4 (refonte): several barcodes per product, and "Pas trouvé" when putting groceries
-- away. Additive: no existing row changes meaning.
--
-- products.barcode stays the main code (shown on the sheet, used for Open Food Facts).
-- public.product_barcodes holds the other codes of a product: the old packaging and the new
-- one are both recognised. A code identifies at most one product of a reserve, whichever
-- table holds it: each table keeps its own unique constraint, and a trigger on each side
-- refuses a code the other side already holds. Every writer locks the reserve row first
-- (mutate_reserve), so two transactions never check the same reserve at the same time.

create table public.product_barcodes (
  reserve_id uuid not null,
  barcode text not null check (barcode ~ '^[0-9]{4,32}$'),
  product_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (reserve_id,barcode),
  foreign key (reserve_id,product_id) references public.products(reserve_id,id) on delete cascade
);
create index product_barcodes_by_product on public.product_barcodes(product_id);
alter table public.product_barcodes enable row level security;
revoke all on public.product_barcodes from public,anon,authenticated,service_role;
grant select on public.product_barcodes to authenticated;
create policy member_read on public.product_barcodes for select to authenticated using (private.is_member(reserve_id));

-- The refusal reuses the main code's constraint name, so every existing action keeps mapping
-- it to barcode_taken.
create function private.refuse_taken_barcode() returns void
language plpgsql stable set search_path = '' as $$
begin
  raise exception using errcode = 'unique_violation', constraint = 'products_reserve_id_barcode_key', message = 'barcode_taken';
end $$;

-- A main code may not be another product's extra code. Taking one of its own extra codes as
-- main code promotes it (the extra row goes away).
create function private.guard_main_barcode() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid;
begin
  if new.barcode is null then return new; end if;
  select product_id into v_owner from public.product_barcodes where reserve_id = new.reserve_id and barcode = new.barcode;
  if not found then return new; end if;
  if v_owner <> new.id then perform private.refuse_taken_barcode(); end if;
  delete from public.product_barcodes where reserve_id = new.reserve_id and barcode = new.barcode;
  return new;
end $$;
create trigger products_main_barcode before insert or update of barcode on public.products
  for each row execute function private.guard_main_barcode();

create function private.guard_extra_barcode() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from public.products where reserve_id = new.reserve_id and barcode = new.barcode) then
    perform private.refuse_taken_barcode();
  end if;
  return new;
end $$;
create trigger product_barcodes_unique_across before insert or update on public.product_barcodes
  for each row execute function private.guard_extra_barcode();

-- At most 20 codes per product (main code included): a guard, not a business rule.
create function private.add_extra_barcode(p_reserve uuid, p_product uuid, p_barcode text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.product_barcodes where product_id = p_product) >= 19 then
    perform private.fail('23514','barcode_limit');
  end if;
  insert into public.product_barcodes(reserve_id,barcode,product_id) values (p_reserve,p_barcode,p_product);
end $$;

-- Rows: every product carries its extra codes (oldest first). Invoker, under RLS.
create or replace function private.product_rows(p_reserve uuid, p_ids uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('quantity',s.quantity,'minimum',s.minimum,'target',s.target,'stock_version',s.version,
    'barcodes',(select coalesce(jsonb_agg(b.barcode order by b.created_at,b.barcode),'[]'::jsonb) from public.product_barcodes b
                where b.reserve_id = p.reserve_id and b.product_id = p.id)) order by p.name,p.id),'[]'::jsonb)
  from public.products p join public.product_stock s on s.product_id = p.id and s.reserve_id = p.reserve_id
  where p.reserve_id = p_reserve and (p_ids is null or p.id = any(p_ids));
$$;

-- Actions -------------------------------------------------------------------------------
-- payload: product_id, barcode. A second code for a product (typed on its sheet).
create function private.act_add_barcode(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_barcode text; v_product public.products;
begin
  perform private.validate_keys(p_payload,array['product_id','barcode']);
  v_id := (p_payload->>'product_id')::uuid;
  v_barcode := btrim(p_payload->>'barcode');
  if v_barcode is null or v_barcode !~ '^[0-9]{4,32}$' then perform private.fail('22023','invalid_barcode'); end if;
  select * into v_product from public.products where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  if v_product.barcode is null then
    -- No main code yet: the new code becomes it.
    begin
      update public.products set barcode = v_barcode,updated_at = clock_timestamp() where id = v_id;
    exception when unique_violation then perform private.fail('23505','barcode_taken');
    end;
  elsif v_product.barcode = v_barcode
     or exists(select 1 from public.product_barcodes where reserve_id = p_reserve.id and barcode = v_barcode and product_id = v_id) then
    perform private.fail('23505','barcode_taken');
  else
    begin
      perform private.add_extra_barcode(p_reserve.id,v_id,v_barcode);
    exception when unique_violation then perform private.fail('23505','barcode_taken');
    end;
    update public.products set updated_at = clock_timestamp() where id = v_id;
  end if;
  return private.result(jsonb_build_object('product_id',v_id),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

-- payload: product_id, barcode. Removes an extra code; removing the main code promotes the
-- oldest extra code, if any. An incomplete product keeps its code (it is its only identity).
create function private.act_remove_barcode(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_barcode text; v_product public.products; v_next text;
begin
  perform private.validate_keys(p_payload,array['product_id','barcode']);
  v_id := (p_payload->>'product_id')::uuid;
  v_barcode := p_payload->>'barcode';
  select * into v_product from public.products where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  if v_product.barcode is not distinct from v_barcode then
    select barcode into v_next from public.product_barcodes where reserve_id = p_reserve.id and product_id = v_id
      order by created_at,barcode limit 1;
    if v_product.incomplete_since is not null and v_next is null then perform private.fail('23514','invalid_field'); end if;
    -- The promotion trigger removes the promoted extra row.
    update public.products set barcode = v_next,updated_at = clock_timestamp() where id = v_id;
  else
    delete from public.product_barcodes where reserve_id = p_reserve.id and product_id = v_id and barcode = v_barcode;
    if not found then perform private.fail('P0002','barcode_not_found'); end if;
    update public.products set updated_at = clock_timestamp() where id = v_id;
  end if;
  return private.result(jsonb_build_object('product_id',v_id),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

-- "C'est un produit que j'ai déjà": the chosen product now KEEPS its code and gains the code
-- of the incomplete product (and any extra code of it) instead of having its code replaced.
-- Without a main code, the incomplete product's code becomes the main one. Stock, Open Food
-- Facts reference and manual lines: unchanged from phase 3b.
create or replace function private.act_merge_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_source public.products; v_target public.products; v_quantity integer; v_stock public.product_stock;
  v_detached uuid[]; v_codes text[]; v_code text;
begin
  perform private.validate_keys(p_payload,array['product_id','into_id']);
  if (p_payload->>'product_id')::uuid is not distinct from (p_payload->>'into_id')::uuid then perform private.fail('22023','invalid_payload'); end if;
  select * into v_source from public.products where id = (p_payload->>'product_id')::uuid and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  if v_source.incomplete_since is null then perform private.fail('22023','product_complete'); end if;
  select * into v_target from public.products where id = (p_payload->>'into_id')::uuid and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  select quantity into v_quantity from public.product_stock where product_id = v_source.id for update;
  -- Codes of the incomplete product, main first, read before its removal frees them.
  select array_remove(array[v_source.barcode] || coalesce(array_agg(b.barcode order by b.created_at,b.barcode),'{}'),null) into v_codes
    from public.product_barcodes b where b.reserve_id = p_reserve.id and b.product_id = v_source.id;
  with detached as (
    update public.shopping_items set product_id = null,version = version+1,updated_at = clock_timestamp()
      where product_id = v_source.id and reserve_id = p_reserve.id returning id)
  select coalesce(array_agg(id),'{}') into v_detached from detached;
  delete from public.products where id = v_source.id;
  foreach v_code in array v_codes loop
    if v_target.barcode is null then
      update public.products set barcode = v_code where id = v_target.id returning * into v_target;
    else
      perform private.add_extra_barcode(p_reserve.id,v_target.id,v_code);
    end if;
  end loop;
  update public.products set
    off_barcode = case when off_barcode is null then v_source.off_barcode else off_barcode end,
    off_image_url = case when off_barcode is null then v_source.off_image_url else off_image_url end,
    updated_at = clock_timestamp()
    where id = v_target.id;
  if v_quantity > 0 then
    v_stock := private.apply_stock_delta(p_reserve.id,v_target.id,v_quantity);
  else
    select * into v_stock from public.product_stock where product_id = v_target.id;
  end if;
  return private.result(jsonb_build_object('product_id',v_target.id,'merged',v_source.id,'stock',v_stock.quantity,'stock_version',v_stock.version),
    jsonb_build_object('products',jsonb_build_array(v_target.id),'removed_products',jsonb_build_array(v_source.id),'shopping',to_jsonb(v_detached)));
end $$;

-- "Ranger les courses" with "Pas trouvé": the confirmed quantities enter the stock, the put
-- away lines leave the list, and the lines not found stay in it, unchecked, all in one
-- transaction. payload: entries [{product_id, quantity}], items (manual ids leaving),
-- marks (product ids of automatic lines leaving), unchecked_items, unchecked_marks.
create or replace function private.act_put_away(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e record; v_products jsonb := '[]'::jsonb; v_items uuid[]; v_marks uuid[]; v_keep_items uuid[]; v_keep_marks uuid[]; v_key text;
begin
  perform private.validate_keys(p_payload,array['entries','items','marks','unchecked_items','unchecked_marks']);
  foreach v_key in array array['items','marks','unchecked_items','unchecked_marks'] loop
    if jsonb_typeof(coalesce(p_payload->v_key,'[]')) <> 'array' or jsonb_array_length(coalesce(p_payload->v_key,'[]')) > 200 then
      perform private.fail('22023','invalid_payload');
    end if;
  end loop;
  v_items := private.uuids(p_payload->'items');
  v_marks := private.uuids(p_payload->'marks');
  v_keep_items := private.uuids(p_payload->'unchecked_items');
  v_keep_marks := private.uuids(p_payload->'unchecked_marks');
  if v_items && v_keep_items or v_marks && v_keep_marks then perform private.fail('22023','invalid_payload'); end if;
  if (select count(*) from public.shopping_items where reserve_id = p_reserve.id and id = any(v_items || v_keep_items))
     <> cardinality(v_items) + cardinality(v_keep_items) then
    perform private.fail('P0002','shopping_not_found');
  end if;
  for e in select * from private.stock_entries(coalesce(p_payload->'entries','[]'),'quantity',true) order by product_id loop
    perform private.apply_stock_delta(p_reserve.id,e.product_id,e.delta);
    v_products := v_products || to_jsonb(e.product_id);
  end loop;
  delete from public.shopping_items where reserve_id = p_reserve.id and id = any(v_items);
  delete from public.shopping_marks where reserve_id = p_reserve.id and product_id = any(v_marks);
  update public.shopping_items set checked = false,version = version+1,updated_at = clock_timestamp()
    where reserve_id = p_reserve.id and id = any(v_keep_items) and checked;
  update public.shopping_marks set checked = false,version = version+1,updated_at = clock_timestamp()
    where reserve_id = p_reserve.id and product_id = any(v_keep_marks) and checked;
  -- A mark with nothing left to say is not kept.
  delete from public.shopping_marks
    where reserve_id = p_reserve.id and product_id = any(v_keep_marks) and not checked and not dismissed and quantity_offset = 0;
  return private.result(jsonb_build_object('stored',jsonb_array_length(v_products)),
    jsonb_build_object('products',v_products || to_jsonb(v_marks) || to_jsonb(v_keep_marks),
      'shopping',to_jsonb(v_keep_items),'removed_shopping',to_jsonb(v_items)));
end $$;

-- Products created before this migration have no extra code; the snapshot shape changed.
update public.reserves set revision = revision + 1, updated_at = now();

revoke all on all functions in schema private from public,anon,authenticated,service_role;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.product_rows(uuid,uuid[]), private.shopping_rows(uuid,uuid[]), private.category_rows(uuid,uuid[]), private.mark_rows(uuid,uuid[]) to authenticated;
notify pgrst, 'reload schema';
