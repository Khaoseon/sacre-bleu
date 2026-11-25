-- Phase 1 (refonte), step 3: retire link invitations, JSON restoration and the Edge photo
-- processor. A product photo becomes an ordinary reserve write (action "photo").

-- Invitations ------------------------------------------------------------------------
-- Both accounts are linked. A member is added by the project owner in the SQL editor:
--   select private.add_member('<reserve id>', '<confirmed email>');
drop function public.accept_invitation(uuid,uuid,text);
drop function public.invite_member(uuid,uuid,text);
drop table private.invitations;
create function private.add_member(p_reserve uuid, p_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  select id into v_user from auth.users
    where lower(email) = lower(btrim(p_email)) and email_confirmed_at is not null and not coalesce(is_anonymous,false);
  if v_user is null then perform private.fail('P0002','account_not_found'); end if;
  insert into public.reserve_members(reserve_id,user_id,role) values (p_reserve,v_user,'member');
  update public.reserves set revision = revision+1,updated_at = clock_timestamp() where id = p_reserve;
end $$;

-- JSON restoration -------------------------------------------------------------------
drop function public.restore_reserve(uuid,uuid,bigint,jsonb);
drop function private.validate_user_backup(jsonb);

-- Photos -----------------------------------------------------------------------------
-- No decoder, service role or rate table: the phone resizes and re-encodes (which drops
-- EXIF/GPS); the server checks size, JPEG signature and digest. Existing photos are kept.
drop trigger guard_product_photo on public.products;
drop function private.guard_product_photo();
drop function public.commit_product_photo(uuid,uuid,uuid,uuid,text,bigint,text,text,integer,integer);
drop function public.claim_product_photo(uuid);
drop table private.photo_rate;
alter table private.product_photos drop column width, drop column height;

-- payload: product_id, expected_path, expected_version, hash (null removes), data (base64 JPEG).
-- A retry that lost its bytes (same hash, no data) is fenced: it stores an "aborted" receipt,
-- so the original attempt can never commit after the client was told it failed.
create function private.act_photo(p_reserve public.reserves, p_request uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_hash text; v_product public.products; v_bytes bytea; v_path text;
begin
  perform private.validate_keys(p_payload,array['product_id','expected_path','expected_version','hash','data']);
  v_id := (p_payload->>'product_id')::uuid;
  v_hash := p_payload->>'hash';
  if v_hash is not null and not (p_payload ? 'data') then
    return private.result(jsonb_build_object('unchanged',true,'aborted',true,'product_id',v_id),'{}'::jsonb);
  end if;
  select * into v_product from public.products where id = v_id and reserve_id = p_reserve.id for update;
  if not found then perform private.fail('P0002','product_not_found'); end if;
  if v_product.photo_path is distinct from p_payload->>'expected_path'
     or v_product.photo_version is distinct from (p_payload->>'expected_version')::bigint then
    perform private.conflict('photo_stale');
  end if;
  if v_hash is null then
    if p_payload ? 'data' then perform private.fail('22023','invalid_photo'); end if;
    delete from private.product_photos where product_id = v_id and reserve_id = p_reserve.id;
    v_path := null;
  else
    if v_hash !~ '^[a-f0-9]{64}$' or jsonb_typeof(p_payload->'data') <> 'string' or length(p_payload->>'data') > 666668 then
      perform private.fail('22023','invalid_photo');
    end if;
    begin
      v_bytes := decode(p_payload->>'data','base64');
    exception when others then perform private.fail('22023','invalid_photo');
    end;
    if encode(extensions.digest(v_bytes,'sha256'),'hex') <> v_hash then perform private.fail('22023','invalid_photo'); end if;
    -- Household cap: 40 photos. Replacing a photo does not take another slot.
    if (select count(*) from private.product_photos where reserve_id = p_reserve.id and product_id <> v_id) >= 40 then
      perform private.fail('23514','photo_quota');
    end if;
    v_path := p_reserve.id::text || '/' || v_id::text || '/' || gen_random_uuid()::text || '.jpg';
    begin
      insert into private.product_photos(product_id,reserve_id,path,bytes) values (v_id,p_reserve.id,v_path,v_bytes)
        on conflict (product_id) do update set path = excluded.path, bytes = excluded.bytes;
    exception when check_violation then perform private.fail('22023','invalid_photo');
    end;
  end if;
  update public.products set photo_path = v_path, photo_version = photo_version+1, updated_at = clock_timestamp()
    where id = v_id and reserve_id = p_reserve.id;
  return private.result(jsonb_build_object('product_id',v_id),jsonb_build_object('products',jsonb_build_array(v_id)));
end $$;

-- Same read contract as before, coded refusal.
create or replace function public.read_product_photo(p_reserve_id uuid,p_product_id uuid,p_path text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not private.is_member(p_reserve_id) then perform private.fail('42501','reserve_forbidden'); end if;
  perform set_config('response.headers','[{"Cache-Control":"no-store, private"}]',true);
  return (select jsonb_build_object('data',encode(f.bytes,'base64'))
    from private.product_photos f join public.products p on p.id = f.product_id and p.reserve_id = f.reserve_id
    where f.reserve_id = p_reserve_id and f.product_id = p_product_id and f.path = p_path and p.photo_path = f.path);
end $$;

revoke all on function private.add_member(uuid,text), private.act_photo(public.reserves,uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.read_product_photo(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.read_product_photo(uuid,uuid,text) to authenticated;
notify pgrst, 'reload schema';
