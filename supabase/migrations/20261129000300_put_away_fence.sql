-- Phase 4 review: « Ranger les courses » is fenced on the lines it puts away. Without it,
-- both phones validating the same checked automatic line entered its stock twice (the
-- second deletion of the mark was a silent no-op), and a manual line unchecked meanwhile
-- by the other phone was still put away. Every line put away must still exist AND be
-- checked; otherwise nothing is written and the conflict list_changed (HTTP 409) is
-- returned, so the screen rereads the list. Lines « Pas trouvé » only need to exist.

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
  if (select count(*) from public.shopping_items where reserve_id = p_reserve.id and id = any(v_keep_items)) <> cardinality(v_keep_items) then
    perform private.fail('P0002','shopping_not_found');
  end if;
  -- The fence: what is put away is still on the list, still checked.
  if (select count(*) from public.shopping_items where reserve_id = p_reserve.id and id = any(v_items) and checked) <> cardinality(v_items)
     or (select count(*) from public.shopping_marks where reserve_id = p_reserve.id and product_id = any(v_marks) and checked) <> cardinality(v_marks) then
    perform private.conflict('list_changed');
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
  delete from public.shopping_marks
    where reserve_id = p_reserve.id and product_id = any(v_keep_marks) and not checked and not dismissed and quantity_offset = 0;
  return private.result(jsonb_build_object('stored',jsonb_array_length(v_products)),
    jsonb_build_object('products',v_products || to_jsonb(v_marks) || to_jsonb(v_keep_marks),
      'shopping',to_jsonb(v_keep_items),'removed_shopping',to_jsonb(v_items)));
end $$;

revoke all on all functions in schema private from public,anon,authenticated,service_role;
grant execute on function private.is_member(uuid) to authenticated;
grant execute on function private.product_rows(uuid,uuid[]), private.shopping_rows(uuid,uuid[]), private.category_rows(uuid,uuid[]), private.mark_rows(uuid,uuid[]) to authenticated;
notify pgrst, 'reload schema';
