-- Phase 4 (refonte): a first name per member, so manual shopping lines can show who added
-- them ("qui a mis ça ?"). Each member writes only their own name, through an ordinary
-- action; receipts carry the member rows when they change, so the other phone patches its
-- snapshot like any other write.

alter table public.reserve_members add column display_name text
  check (display_name is null or (display_name = btrim(display_name) and char_length(display_name) between 1 and 40));

-- payload: name (1…40 characters, trimmed; null or blank removes it). Own membership only.
create function private.act_set_member_name(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  perform private.validate_keys(p_payload,array['name']);
  if not p_payload ? 'name' or jsonb_typeof(p_payload->'name') not in ('string','null') then perform private.fail('22023','invalid_payload'); end if;
  v_name := nullif(btrim(p_payload->>'name'),'');
  if char_length(v_name) > 40 then perform private.fail('23514','invalid_field'); end if;
  update public.reserve_members set display_name = v_name where reserve_id = p_reserve.id and user_id = auth.uid();
  if not found then perform private.fail('42501','reserve_forbidden'); end if;
  return private.result(jsonb_build_object('user_id',auth.uid()),jsonb_build_object('members',true));
end $$;

-- Receipts: "members" holds every member row when an action touched them, none otherwise.
create or replace function private.changes(p_reserve uuid, p_touched jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'products', private.product_rows(p_reserve, private.uuids(p_touched->'products')),
    'marks', private.mark_rows(p_reserve, private.uuids(p_touched->'products')),
    'shopping', private.shopping_rows(p_reserve, private.uuids(p_touched->'shopping')),
    'categories', private.category_rows(p_reserve, private.uuids(p_touched->'categories')),
    'members', case when coalesce((p_touched->>'members')::boolean,false) then
      (select coalesce(jsonb_agg(to_jsonb(m) order by m.joined_at),'[]'::jsonb) from public.reserve_members m where m.reserve_id = p_reserve)
      else '[]'::jsonb end,
    'removed', jsonb_build_object(
      'products', to_jsonb(private.uuids(p_touched->'removed_products')),
      'shopping', to_jsonb(private.uuids(p_touched->'removed_shopping')),
      'categories', to_jsonb(private.uuids(p_touched->'removed_categories'))));
$$;

revoke all on all functions in schema private from public,anon,authenticated,service_role;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.product_rows(uuid,uuid[]), private.shopping_rows(uuid,uuid[]), private.category_rows(uuid,uuid[]), private.mark_rows(uuid,uuid[]) to authenticated;
notify pgrst, 'reload schema';
