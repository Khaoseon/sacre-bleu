-- Phase 1 (refonte), step 6: receipt retention and account deletion.
--
-- Receipts and scan records older than 30 days are purged as the same account writes
-- (no scheduler; only the caller's own rows, skipping rows another transaction holds).
-- A purged receipt leaves a tombstone for a year: replaying its request id is then
-- refused (request_expired) instead of applying the intention a second time.
--
-- A member account can be deleted from the Supabase dashboard: its membership, receipts
-- and scan records go with it, and the reserve revision moves so the other phone reloads.
-- The reserve owner's account stays protected (restrict): deleting it would delete the
-- shared reserve of the other member.

alter table public.reserve_members drop constraint reserve_members_user_id_fkey,
  add constraint reserve_members_user_id_fkey foreign key (user_id) references auth.users(id) on delete cascade;
alter table private.requests drop constraint requests_actor_id_fkey,
  add constraint requests_actor_id_fkey foreign key (actor_id) references auth.users(id) on delete cascade;
alter table private.scan_operations drop constraint scan_operations_actor_id_fkey,
  add constraint scan_operations_actor_id_fkey foreign key (actor_id) references auth.users(id) on delete cascade;

create table private.request_tombstones (
  actor_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  purged_at timestamptz not null default now(),
  primary key (actor_id,request_id)
);
alter table private.request_tombstones enable row level security;
revoke all on private.request_tombstones from public,anon,authenticated,service_role;

create index requests_by_actor_age on private.requests(actor_id,created_at);
create index scans_by_actor_age on private.scan_operations(actor_id,created_at);
create index tombstones_by_age on private.request_tombstones(purged_at);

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
  if exists(select 1 from private.request_tombstones where actor_id = v_actor and request_id = p_key) then
    perform private.fail('22023','request_expired');
  end if;
  return null;
end $$;

create or replace function private.finish_request(p_key uuid,p_parameters jsonb,p_response jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := auth.uid();
begin
  with old as (
    delete from private.requests where ctid in (
      select ctid from private.requests
        where actor_id = v_actor and created_at < clock_timestamp() - interval '30 days'
        for update skip locked)
    returning actor_id, request_id)
  insert into private.request_tombstones(actor_id,request_id) select actor_id, request_id from old
    on conflict do nothing;
  delete from private.scan_operations where ctid in (
    select ctid from private.scan_operations
      where actor_id = v_actor and created_at < clock_timestamp() - interval '30 days'
      for update skip locked);
  delete from private.request_tombstones where ctid in (
    select ctid from private.request_tombstones
      where actor_id = v_actor and purged_at < clock_timestamp() - interval '365 days'
      for update skip locked);
  insert into private.requests(actor_id,request_id,parameters,response) values (v_actor,p_key,p_parameters,p_response);
  return p_response;
end $$;

-- A membership removed by an account deletion moves the revision of its reserve.
create function private.membership_removed() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.reserves set revision = revision + 1, updated_at = clock_timestamp() where id = old.reserve_id;
  return null;
end $$;
create trigger membership_removed after delete on public.reserve_members for each row execute function private.membership_removed();

revoke all on function private.begin_request(uuid,jsonb), private.finish_request(uuid,jsonb,jsonb), private.membership_removed() from public,anon,authenticated,service_role;
