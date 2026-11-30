-- Phase 3b (refonte): products to complete ("À compléter"), shopping line authors and a cap
-- on the shared Open Food Facts delay. Additive: no existing row changes meaning.
--
-- A scanned unknown code never opens a form. The product is created at once, marked
-- incomplete (incomplete_since), named from Open Food Facts when it answered, otherwise
-- left without a name: a name may be null only while the product is incomplete and has a
-- barcode. In Add mode the creation also records a scan of N packages, so the scanner can
-- correct it (×N) or undo it like any other scan; undoing the scan that created the
-- product removes the product, which is exactly the state before the scan (the correction
-- already requires that nothing changed in the reserve since).

-- Incomplete products ------------------------------------------------------------------
alter table public.products add column incomplete_since timestamptz;
alter table public.products alter column name drop not null;
alter table public.products add constraint products_named_unless_incomplete
  check (name is not null or (incomplete_since is not null and barcode is not null));
create index products_incomplete on public.products(reserve_id,incomplete_since) where incomplete_since is not null;
alter table private.scan_operations add column created_product boolean not null default false;

-- Shopping line authors (shown in phase 4) -----------------------------------------------
-- Lines written before this migration have no known author. A deleted account leaves its
-- lines in place, without author.
alter table public.shopping_items add column created_by uuid references auth.users(id) on delete set null;
create index shopping_by_author on public.shopping_items(created_by) where created_by is not null;

-- Actions -------------------------------------------------------------------------------
-- payload: id?, barcode (required), name?, brand?, size?, unit?, category_id?, off_barcode?,
-- off_image_url?, quantity (0…9999; above 0 it is recorded as a scan of the caller).
create function private.act_create_incomplete(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_quantity integer; v_barcode text; v_stock public.product_stock; v_constraint text; v_response jsonb;
begin
  perform private.validate_keys(p_payload,array['id','barcode','name','brand','size','unit','category_id','off_barcode','off_image_url','quantity']);
  v_id := coalesce((p_payload->>'id')::uuid,gen_random_uuid());
  v_quantity := coalesce((p_payload->>'quantity')::integer,0);
  if v_quantity not between 0 and 9999 then perform private.fail('22023','invalid_quantity'); end if;
  v_barcode := nullif(btrim(p_payload->>'barcode'),'');
  if v_barcode is null then perform private.fail('22023','invalid_payload'); end if;
  begin
    insert into public.products(id,reserve_id,name,barcode,brand,size,unit,category_id,off_barcode,off_image_url,incomplete_since) values (
      v_id,p_reserve.id,nullif(btrim(p_payload->>'name'),''),v_barcode,nullif(btrim(p_payload->>'brand'),''),
      (p_payload->>'size')::numeric,p_payload->>'unit',(p_payload->>'category_id')::uuid,p_payload->>'off_barcode',p_payload->>'off_image_url',clock_timestamp());
    insert into public.product_stock(product_id,reserve_id,quantity) values (v_id,p_reserve.id,0);
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'products_reserve_id_barcode_key' then perform private.fail('23505','barcode_taken'); end if;
      perform private.fail('23505','already_exists');
    when foreign_key_violation then perform private.fail('P0002','category_not_found');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  v_response := jsonb_build_object('product_id',v_id,'stock',0);
  if v_quantity > 0 then
    v_stock := private.apply_stock_delta(p_reserve.id,v_id,v_quantity);
    insert into private.scan_operations(id,reserve_id,product_id,actor_id,mode,quantity,last_revision,last_stock_version,created_product)
      values (p_request,p_reserve.id,v_id,auth.uid(),1,v_quantity,p_reserve.revision+1,v_stock.version,true);
    v_response := v_response || jsonb_build_object('scan_id',p_request,'scan_version',1,'processed',v_quantity,
      'stock',v_stock.quantity,'stock_version',v_stock.version);
  end if;
  return private.result(v_response,jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

-- Correction of the caller's own scan. Undoing the scan that created a product removes it.
create or replace function private.correct_scan(p_reserve public.reserves, p_payload jsonb, p_undo boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_scan private.scan_operations; v_id uuid; v_stock public.product_stock; v_total integer; v_detached uuid[];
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
  if p_undo and v_scan.created_product
     and exists(select 1 from public.products where id = v_id and reserve_id = p_reserve.id and incomplete_since is not null) then
    update private.scan_operations set quantity = 0,version = version+1,cancelled = true,last_revision = p_reserve.revision+1
      where id = v_scan.id returning * into v_scan;
    with detached as (
      update public.shopping_items set product_id = null,version = version+1,updated_at = clock_timestamp()
        where product_id = v_id and reserve_id = p_reserve.id returning id)
    select coalesce(array_agg(id),'{}') into v_detached from detached;
    delete from public.products where id = v_id and reserve_id = p_reserve.id;
    return private.result(jsonb_build_object('scan_id',v_scan.id,'scan_version',v_scan.version,'processed',0,'product_id',v_id,
      'stock',0,'cancelled',true,'deleted',true),
      jsonb_build_object('removed_products',jsonb_build_array(v_id),'shopping',to_jsonb(v_detached)));
  end if;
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

-- Completes a product: it leaves "À compléter". payload: product_id, name?, category_id?,
-- minimum?, target?. The product must have a name once complete (name_required).
create function private.act_complete_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_product public.products; v_name text;
begin
  perform private.validate_keys(p_payload,array['product_id','name','category_id','minimum','target']);
  v_id := (p_payload->>'product_id')::uuid;
  select * into v_product from public.products where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  v_name := case when p_payload ? 'name' then nullif(btrim(p_payload->>'name'),'') else v_product.name end;
  if v_name is null then perform private.fail('23514','name_required'); end if;
  begin
    update public.products set name = v_name,
      category_id = case when p_payload ? 'category_id' then (p_payload->>'category_id')::uuid else category_id end,
      incomplete_since = null,updated_at = clock_timestamp()
      where id = v_id;
    if p_payload ? 'minimum' or p_payload ? 'target' then
      update public.product_stock set
        minimum = case when p_payload ? 'minimum' then (p_payload->>'minimum')::integer else minimum end,
        target = case when p_payload ? 'target' then (p_payload->>'target')::integer
                      when p_payload ? 'minimum' and p_payload->>'minimum' is null then null else target end,
        version = version+1,updated_at = clock_timestamp() where product_id = v_id;
      perform private.settle_marks(p_reserve.id,v_id);
    end if;
  exception
    when foreign_key_violation then perform private.fail('P0002','category_not_found');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('product_id',v_id),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

-- "C'est un produit que j'ai déjà": an incomplete product (new packaging, new code) is merged
-- into an existing one. The existing product takes the barcode and the stock; its name,
-- category, thresholds and photo stay; it keeps its own Open Food Facts reference unless it
-- has none. Manual lines of the incomplete product become free lines. payload: product_id
-- (the incomplete one), into_id.
create function private.act_merge_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_source public.products; v_target public.products; v_quantity integer; v_stock public.product_stock; v_detached uuid[];
begin
  perform private.validate_keys(p_payload,array['product_id','into_id']);
  if (p_payload->>'product_id')::uuid is not distinct from (p_payload->>'into_id')::uuid then perform private.fail('22023','invalid_payload'); end if;
  select * into v_source from public.products where id = (p_payload->>'product_id')::uuid and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  if v_source.incomplete_since is null then perform private.fail('22023','product_complete'); end if;
  select * into v_target from public.products where id = (p_payload->>'into_id')::uuid and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  select quantity into v_quantity from public.product_stock where product_id = v_source.id for update;
  with detached as (
    update public.shopping_items set product_id = null,version = version+1,updated_at = clock_timestamp()
      where product_id = v_source.id and reserve_id = p_reserve.id returning id)
  select coalesce(array_agg(id),'{}') into v_detached from detached;
  delete from public.products where id = v_source.id;
  update public.products set barcode = coalesce(v_source.barcode,barcode),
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

-- Manual lines record their author; a nameless product's line is named by its barcode.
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
      if v_link is not null then delete from public.shopping_marks where product_id = v_link; end if;
      insert into public.shopping_items(id,reserve_id,product_id,name,quantity,category_id,created_by)
        values (v_id,p_reserve.id,v_link,case when v_link is null then btrim(p_payload->>'name') else coalesce(v_product.name,v_product.barcode) end,
          v_total,(p_payload->>'category_id')::uuid,auth.uid());
    end if;
  exception
    when foreign_key_violation then perform private.fail('P0002','category_not_found');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('shopping_id',v_id),jsonb_build_object('shopping',jsonb_build_array(v_id)));
end $$;

-- Shared Open Food Facts delay ------------------------------------------------------------
-- Any member could block lookups for the whole project for up to 24 hours (phase 1
-- review). A longer requested delay is now capped at 10 minutes: Open Food Facts answers
-- 429 with Retry-After of about a minute, and the Edge isolate keeps its own longer guard.
create or replace function public.claim_product_lookup_slot(p_cooldown_seconds integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_next timestamptz; v_reason text; v_now timestamptz; v_allowed boolean := false; v_delay integer;
begin
  perform private.require_user();
  if not exists(select 1 from public.reserve_members where user_id=auth.uid()) then perform private.fail('42501','membership_required'); end if;
  if p_cooldown_seconds is null or p_cooldown_seconds not between 0 and 86400 then perform private.fail('22023','invalid_delay'); end if;
  v_delay := least(p_cooldown_seconds,600);
  select next_allowed_at,blocked_reason into v_next,v_reason from private.product_lookup_gate where singleton for update;
  v_now := clock_timestamp();
  if v_delay > 0 then
    -- Never extends past the cap, even across repeated requests.
    v_next := least(greatest(v_next,v_now+pg_catalog.make_interval(secs=>v_delay)),v_now+interval '600 seconds');
    v_reason := 'rate-limit';
  elsif v_next <= v_now then
    v_allowed := true;
    v_next := v_now+interval '6 seconds';
    v_reason := 'cooldown';
  end if;
  update private.product_lookup_gate set next_allowed_at=v_next,blocked_reason=v_reason where singleton;
  return jsonb_build_object('allowed',v_allowed,'reason',v_reason,
    'retry_after_seconds',greatest(1,ceil(extract(epoch from (v_next-v_now)))::integer));
end $$;

revoke all on all functions in schema private from public,anon,authenticated,service_role;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.product_rows(uuid,uuid[]), private.shopping_rows(uuid,uuid[]), private.category_rows(uuid,uuid[]), private.mark_rows(uuid,uuid[]) to authenticated;
revoke all on function public.claim_product_lookup_slot(integer) from public,anon,authenticated,service_role;
grant execute on function public.claim_product_lookup_slot(integer) to authenticated;
notify pgrst, 'reload schema';
