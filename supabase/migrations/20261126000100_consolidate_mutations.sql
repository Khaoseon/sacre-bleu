-- Phase 1 (refonte), step 2: one living definition of every reserve write.
-- Business behaviour is unchanged. Three things change:
--   * refusals keep their SQLSTATE but carry a stable code as message (never a sentence);
--   * public.mutate_reserve becomes a thin dispatcher (idempotency, lock, revision, receipt)
--     over one private function per action, so a later change edits one small function;
--   * receipts carry the rows they changed ("changes"), so a client that knows revision N
--     can apply the receipt of revision N+1 without reading the whole snapshot again.

-- Refusals ------------------------------------------------------------------------------
create function private.fail(p_state text, p_code text) returns void
language plpgsql stable set search_path = '' as $$
begin
  raise exception using errcode = p_state, message = p_code;
end $$;
-- HTTP 409 with JSON code 40001 through SQLSTATE PGRST: PostgREST does not retry it.
create function private.conflict(p_code text) returns void
language plpgsql stable set search_path = '' as $$
begin
  raise sqlstate 'PGRST' using
    message = jsonb_build_object('code','40001','message',p_code,'details',null,'hint',null)::text,
    detail = '{"status":409,"headers":{}}';
end $$;

create or replace function private.require_user() returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null or not exists(select 1 from auth.users where id = v_user and not coalesce(is_anonymous,false) and email_confirmed_at is not null) then
    perform private.fail('42501','auth_required');
  end if;
  return v_user;
end $$;
create or replace function private.lock_reserve(p_reserve uuid) returns public.reserves language plpgsql security definer set search_path = '' as $$
declare v_row public.reserves;
begin
  perform private.require_user();
  if not private.is_member(p_reserve) then perform private.fail('42501','reserve_forbidden'); end if;
  select * into v_row from public.reserves where id = p_reserve for update;
  if not found or not private.is_member(p_reserve) then perform private.fail('42501','reserve_forbidden'); end if;
  return v_row;
end $$;
create or replace function private.enforce_member_limit() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner uuid;
begin
  select owner_id into v_owner from public.reserves where id = new.reserve_id for update;
  if (new.role = 'owner') is distinct from (new.user_id = v_owner) then perform private.fail('23514','member_role_invalid'); end if;
  if tg_op = 'UPDATE' and (old.reserve_id,old.user_id,old.role) is distinct from (new.reserve_id,new.user_id,new.role) then
    perform private.fail('42501','member_immutable');
  end if;
  if tg_op = 'INSERT' and (select count(*) from public.reserve_members where reserve_id = new.reserve_id) >= 2 then
    perform private.fail('23514','member_limit');
  end if;
  return new;
end $$;
create or replace function private.begin_request(p_key uuid,p_parameters jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.require_user(); v_old private.requests;
begin
  if p_key is null then perform private.fail('22023','idempotency_key_required'); end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_actor::text || ':' || p_key::text,0));
  select * into v_old from private.requests where actor_id = v_actor and request_id = p_key;
  if found then
    if v_old.parameters <> p_parameters then perform private.fail('22023','idempotency_key_reused'); end if;
    return v_old.response;
  end if;
  return null;
end $$;
create or replace function private.validate_keys(p_payload jsonb,p_allowed text[]) returns void language plpgsql stable set search_path = '' as $$
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or exists(select 1 from jsonb_object_keys(p_payload) k where not (k = any(p_allowed))) then
    perform private.fail('22023','invalid_payload');
  end if;
end $$;

-- Row views shared by the snapshot and the receipts ----------------------------------
-- Security invoker: under RLS when read by a member, unrestricted only inside the
-- privileged dispatcher after its own membership check.
create function private.product_rows(p_reserve uuid, p_ids uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('quantity',s.quantity,'minimum',s.minimum,'stock_version',s.version) order by p.name,p.id),'[]'::jsonb)
  from public.products p join public.product_stock s on s.product_id = p.id and s.reserve_id = p.reserve_id
  where p.reserve_id = p_reserve and (p_ids is null or p.id = any(p_ids));
$$;
create function private.shopping_rows(p_reserve uuid, p_ids uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at,i.id),'[]'::jsonb)
  from public.shopping_items i
  where i.reserve_id = p_reserve and (p_ids is null or i.id = any(p_ids));
$$;
create function private.uuids(p jsonb) returns uuid[] language sql immutable set search_path = '' as $$
  select coalesce(array(select distinct value::uuid from jsonb_array_elements_text(coalesce(p,'[]'::jsonb)) value),'{}'::uuid[]);
$$;
-- touched: {"products":[...],"shopping":[...],"removed_products":[...],"removed_shopping":[...]}
create function private.changes(p_reserve uuid, p_touched jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'products', private.product_rows(p_reserve, private.uuids(p_touched->'products')),
    'shopping', private.shopping_rows(p_reserve, private.uuids(p_touched->'shopping')),
    'removed', jsonb_build_object(
      'products', to_jsonb(private.uuids(p_touched->'removed_products')),
      'shopping', to_jsonb(private.uuids(p_touched->'removed_shopping'))));
$$;
create function private.result(p_response jsonb, p_touched jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('response',p_response,'touched',p_touched);
$$;

-- The only stock writer --------------------------------------------------------------
create function private.apply_stock_delta(p_reserve uuid, p_product uuid, p_delta integer) returns public.product_stock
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
  return v_stock;
end $$;

-- Catalogue --------------------------------------------------------------------------
create function private.act_create_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_initial integer; v_constraint text;
begin
  perform private.validate_keys(p_payload,array['id','name','barcode','brand','size','unit','category','off_barcode','off_image_url','initial_quantity','minimum']);
  v_id := coalesce((p_payload->>'id')::uuid,gen_random_uuid());
  v_initial := coalesce((p_payload->>'initial_quantity')::integer,0);
  begin
    insert into public.products(id,reserve_id,name,barcode,brand,size,unit,category,off_barcode,off_image_url) values (
      v_id,p_reserve.id,btrim(p_payload->>'name'),nullif(btrim(p_payload->>'barcode'),''),nullif(btrim(p_payload->>'brand'),''),
      (p_payload->>'size')::numeric,p_payload->>'unit',p_payload->>'category',p_payload->>'off_barcode',p_payload->>'off_image_url');
    insert into public.product_stock(product_id,reserve_id,quantity,minimum) values (v_id,p_reserve.id,v_initial,(p_payload->>'minimum')::integer);
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint = 'products_reserve_id_barcode_key' then perform private.fail('23505','barcode_taken'); end if;
      perform private.fail('23505','already_exists');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('product_id',v_id,'stock',v_initial),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

create function private.act_update_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_constraint text;
begin
  perform private.validate_keys(p_payload,array['product_id','name','barcode','brand','size','unit','category','off_barcode','off_image_url','minimum']);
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
      category = case when p_payload ? 'category' then p_payload->>'category' else category end,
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
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('product_id',v_id),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

create function private.act_delete_product(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_detached uuid[];
begin
  perform private.validate_keys(p_payload,array['product_id']);
  v_id := (p_payload->>'product_id')::uuid;
  if not exists(select 1 from public.products where id = v_id and reserve_id = p_reserve.id) then perform private.fail('P0002','product_not_found'); end if;
  with detached as (
    update public.shopping_items set product_id = null,version = version+1,updated_at = clock_timestamp()
      where product_id = v_id and reserve_id = p_reserve.id returning id)
  select coalesce(array_agg(id),'{}') into v_detached from detached;
  delete from public.products where id = v_id and reserve_id = p_reserve.id;
  return private.result(jsonb_build_object('product_id',v_id,'deleted',true),
    jsonb_build_object('removed_products',jsonb_build_array(v_id),'shopping',to_jsonb(v_detached)));
end $$;

-- Shopping ---------------------------------------------------------------------------
create function private.act_add_shopping(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_link uuid; v_total integer; v_product public.products; v_item public.shopping_items; v_id uuid;
begin
  perform private.validate_keys(p_payload,array['id','product_id','name','quantity']);
  v_link := (p_payload->>'product_id')::uuid;
  v_total := (p_payload->>'quantity')::integer;
  if v_total is null or v_total not between 1 and 9999 then perform private.fail('22023','invalid_quantity'); end if;
  if v_link is not null then
    select * into v_product from public.products where id = v_link and reserve_id = p_reserve.id;
    if not found then perform private.fail('P0002','product_not_found'); end if;
    select * into v_item from public.shopping_items where reserve_id = p_reserve.id and product_id = v_link and not checked for update;
  end if;
  begin
    if v_item.id is not null then
      update public.shopping_items set quantity = quantity+v_total,version = version+1,updated_at = clock_timestamp() where id = v_item.id returning id into v_id;
    else
      v_id := coalesce((p_payload->>'id')::uuid,gen_random_uuid());
      insert into public.shopping_items(id,reserve_id,product_id,name,quantity)
        values (v_id,p_reserve.id,v_link,case when v_link is null then btrim(p_payload->>'name') else v_product.name end,v_total);
    end if;
  exception when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('shopping_id',v_id),jsonb_build_object('shopping',jsonb_build_array(v_id)));
end $$;

create function private.act_update_shopping(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_item public.shopping_items; v_total integer; v_checked boolean;
begin
  perform private.validate_keys(p_payload,array['shopping_id','name','quantity','checked']);
  v_id := (p_payload->>'shopping_id')::uuid;
  select * into v_item from public.shopping_items where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','shopping_not_found'); end if;
  v_total := case when p_payload ? 'quantity' then (p_payload->>'quantity')::integer else v_item.quantity end;
  v_checked := case when p_payload ? 'checked' then (p_payload->>'checked')::boolean when p_payload ? 'quantity' then false else v_item.checked end;
  if not v_checked and v_total = 0 and not (p_payload ? 'quantity') then v_total := 1; end if;
  begin
    update public.shopping_items set name = case when p_payload ? 'name' then btrim(p_payload->>'name') else name end,
      quantity = v_total,checked = v_checked,version = version+1,updated_at = clock_timestamp() where id = v_id;
  exception
    when unique_violation then perform private.fail('23505','already_exists');
    when check_violation or not_null_violation then perform private.fail('23514','invalid_field');
  end;
  return private.result(jsonb_build_object('shopping_id',v_id),jsonb_build_object('shopping',jsonb_build_array(v_id)));
end $$;

create function private.act_delete_shopping(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.validate_keys(p_payload,array['shopping_id']);
  v_id := (p_payload->>'shopping_id')::uuid;
  delete from public.shopping_items where id = v_id and reserve_id = p_reserve.id;
  if not found then perform private.fail('P0002','shopping_not_found'); end if;
  return private.result(jsonb_build_object('shopping_id',v_id,'deleted',true),jsonb_build_object('removed_shopping',jsonb_build_array(v_id)));
end $$;

-- Stock and scans --------------------------------------------------------------------
create function private.linked_shopping_ids(p_reserve uuid, p_product uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(id),'[]'::jsonb) from public.shopping_items where reserve_id = p_reserve and product_id = p_product;
$$;

create function private.move_stock(p_reserve public.reserves, p_request uuid, p_payload jsonb, p_scan boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_delta integer; v_before jsonb; v_stock public.product_stock; v_response jsonb := '{}'::jsonb;
begin
  perform private.validate_keys(p_payload,array['product_id','delta']);
  v_id := (p_payload->>'product_id')::uuid;
  v_delta := (p_payload->>'delta')::integer;
  if v_delta is null or v_delta = 0 or v_delta not between -9999 and 9999 then perform private.fail('22023','invalid_quantity'); end if;
  if not exists(select 1 from public.product_stock where product_id = v_id and reserve_id = p_reserve.id) then perform private.fail('P0002','product_not_found'); end if;
  v_before := private.shopping_snapshot(p_reserve.id,v_id);
  v_stock := private.apply_stock_delta(p_reserve.id,v_id,v_delta);
  if p_scan then
    if v_delta > 0 then perform private.apply_scan_shopping(p_reserve.id,v_before,v_delta); end if;
    insert into private.scan_operations(id,reserve_id,product_id,actor_id,mode,quantity,last_revision,last_stock_version,shopping_before,shopping_after)
      values (p_request,p_reserve.id,v_id,auth.uid(),case when v_delta > 0 then 1 else -1 end,abs(v_delta),p_reserve.revision+1,v_stock.version,v_before,private.shopping_snapshot(p_reserve.id,v_id));
    v_response := jsonb_build_object('scan_id',p_request,'scan_version',1,'processed',abs(v_delta));
  end if;
  return private.result(v_response || jsonb_build_object('product_id',v_id,'stock',v_stock.quantity,'stock_version',v_stock.version),
    jsonb_build_object('products',jsonb_build_array(v_id),'shopping',private.linked_shopping_ids(p_reserve.id,v_id)));
end $$;

-- Compensation of the caller's own scan. Returns {"unchanged":true,...} when the total is the same.
create function private.correct_scan(p_reserve public.reserves, p_payload jsonb, p_undo boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_scan private.scan_operations; v_id uuid; v_stock public.product_stock; v_total integer; v_delta integer;
begin
  perform private.validate_keys(p_payload,case when p_undo then array['scan_id','expected_version'] else array['scan_id','expected_version','quantity'] end);
  select * into v_scan from private.scan_operations where id = (p_payload->>'scan_id')::uuid and reserve_id = p_reserve.id and actor_id = auth.uid() for update;
  if not found then perform private.fail('42501','scan_forbidden'); end if;
  if v_scan.cancelled or v_scan.version is distinct from (p_payload->>'expected_version')::bigint or v_scan.last_revision <> p_reserve.revision then
    perform private.conflict('scan_stale');
  end if;
  v_id := v_scan.product_id;
  select * into v_stock from public.product_stock where product_id = v_id and reserve_id = p_reserve.id for update;
  if not found or v_stock.version <> v_scan.last_stock_version or private.shopping_snapshot(p_reserve.id,v_id) <> v_scan.shopping_after then
    perform private.conflict('scan_stale');
  end if;
  v_total := case when p_undo then 0 else (p_payload->>'quantity')::integer end;
  if v_total is null or (not p_undo and v_total not between 1 and 9999) then perform private.fail('22023','invalid_quantity'); end if;
  if v_total = v_scan.quantity then
    return private.result(jsonb_build_object('unchanged',true,'scan_id',v_scan.id,'scan_version',v_scan.version,'processed',v_total,'product_id',v_id,'stock',v_stock.quantity),
      jsonb_build_object('products',jsonb_build_array(v_id),'shopping',private.linked_shopping_ids(p_reserve.id,v_id)));
  end if;
  v_delta := v_scan.mode*(v_total-v_scan.quantity);
  v_stock := private.apply_stock_delta(p_reserve.id,v_id,v_delta);
  if v_scan.mode = 1 then perform private.apply_scan_shopping(p_reserve.id,v_scan.shopping_before,v_total); end if;
  update private.scan_operations set quantity = v_total,version = version+1,cancelled = p_undo,last_revision = p_reserve.revision+1,
    last_stock_version = v_stock.version,shopping_after = private.shopping_snapshot(p_reserve.id,v_id) where id = v_scan.id returning * into v_scan;
  return private.result(jsonb_build_object('scan_id',v_scan.id,'scan_version',v_scan.version,'processed',v_total,'product_id',v_id,'stock',v_stock.quantity,'stock_version',v_stock.version,'cancelled',v_scan.cancelled),
    jsonb_build_object('products',jsonb_build_array(v_id),'shopping',private.linked_shopping_ids(p_reserve.id,v_id)));
end $$;

create function private.act_stock(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language sql security definer set search_path = '' as $$ select private.move_stock(p_reserve,p_request,p_payload,false) $$;
create function private.act_scan(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language sql security definer set search_path = '' as $$ select private.move_stock(p_reserve,p_request,p_payload,true) $$;
create function private.act_adjust_scan(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language sql security definer set search_path = '' as $$ select private.correct_scan(p_reserve,p_payload,false) $$;
create function private.act_undo_scan(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language sql security definer set search_path = '' as $$ select private.correct_scan(p_reserve,p_payload,true) $$;

-- Dispatcher -------------------------------------------------------------------------
-- An action is exactly a function private.act_<action>(public.reserves,uuid,jsonb): adding an
-- action never copies this dispatcher. The reserve row is the serialization point; every
-- action runs after its lock. A payload field "data" (bulk bytes) is never kept in the
-- receipt journal: its action must also receive and verify its digest.
create or replace function public.mutate_reserve(p_request_id uuid,p_reserve_id uuid,p_action text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_params jsonb := jsonb_build_object('action',p_action,'reserve_id',p_reserve_id,'payload',
    case when jsonb_typeof(p_payload) = 'object' then p_payload - 'data' else p_payload end);
  v_cached jsonb; v_reserve public.reserves; v_result jsonb; v_revision bigint; v_function regprocedure;
begin
  v_cached := private.begin_request(p_request_id,v_params);
  v_reserve := private.lock_reserve(p_reserve_id);
  if v_cached is not null then return v_cached; end if;
  if p_action is not null and p_action ~ '^[a-z][a-z_]{1,39}$' then
    v_function := to_regprocedure('private.act_' || p_action || '(public.reserves,uuid,jsonb)');
  end if;
  if v_function is null then perform private.fail('22023','unknown_action'); end if;
  execute format('select private.%I($1,$2,$3)','act_' || p_action) using v_reserve,p_request_id,p_payload into v_result;
  if coalesce((v_result->'response'->>'unchanged')::boolean,false) then
    -- Nothing written (same scan total, fenced photo): the revision does not move.
    v_revision := v_reserve.revision;
  else
    update public.reserves set revision = revision+1,updated_at = clock_timestamp() where id = p_reserve_id returning revision into v_revision;
  end if;
  return private.finish_request(p_request_id,v_params,
    ((v_result->'response') - 'unchanged') || jsonb_build_object('revision',v_revision,'changes',private.changes(p_reserve_id,v_result->'touched')));
end $$;

-- Reads ------------------------------------------------------------------------------
create or replace function public.get_reserve_snapshot(p_reserve_id uuid) returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'reserve',to_jsonb(r),
    'members',(select coalesce(jsonb_agg(to_jsonb(m) order by m.joined_at),'[]'::jsonb) from public.reserve_members m where m.reserve_id = r.id),
    'products',private.product_rows(r.id,null),
    'shopping',private.shopping_rows(r.id,null)
  ) from public.reserves r where r.id = p_reserve_id;
$$;
-- A few bytes for polling: null when the caller is not a member (RLS).
create function public.get_reserve_revision(p_reserve_id uuid) returns bigint language sql stable security invoker set search_path = '' as $$
  select revision from public.reserves where id = p_reserve_id;
$$;

-- Lookup budget: same behaviour, coded refusals.
create or replace function public.claim_product_lookup_slot(p_cooldown_seconds integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_next timestamptz; v_reason text; v_now timestamptz; v_allowed boolean := false;
begin
  perform private.require_user();
  if not exists(select 1 from public.reserve_members where user_id=auth.uid()) then perform private.fail('42501','membership_required'); end if;
  if p_cooldown_seconds is null or p_cooldown_seconds not between 0 and 86400 then perform private.fail('22023','invalid_delay'); end if;
  select next_allowed_at,blocked_reason into v_next,v_reason from private.product_lookup_gate where singleton for update;
  v_now := clock_timestamp();
  if p_cooldown_seconds > 0 then
    v_next := greatest(v_next,v_now+pg_catalog.make_interval(secs=>p_cooldown_seconds));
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

-- Privileges: helpers stay internal; the two row views are read-only invoker functions
-- that the invoker snapshot needs.
revoke all on all functions in schema private from public,anon,authenticated,service_role;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.product_rows(uuid,uuid[]), private.shopping_rows(uuid,uuid[]) to authenticated;
revoke all on function public.mutate_reserve(uuid,uuid,text,jsonb), public.get_reserve_snapshot(uuid), public.get_reserve_revision(uuid) from public,anon,authenticated,service_role;
grant execute on function public.mutate_reserve(uuid,uuid,text,jsonb), public.get_reserve_snapshot(uuid), public.get_reserve_revision(uuid) to authenticated;
notify pgrst, 'reload schema';
