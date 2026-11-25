-- Phase 1 (refonte), step 6: receipt retention and account deletion.
--
-- Receipts and scan records older than 30 days are purged as writes happen (no scheduler).
-- The idempotency promise therefore lasts 30 days: a client must give up an uncertain
-- intention well before (the phase 2 journal expires them after 7 days).
--
-- A member account can be deleted from the Supabase dashboard: its membership, receipts
-- and scan records go with it. The reserve owner's account stays protected (restrict):
-- deleting it would delete the shared reserve of the other member.

alter table public.reserve_members drop constraint reserve_members_user_id_fkey,
  add constraint reserve_members_user_id_fkey foreign key (user_id) references auth.users(id) on delete cascade;
alter table private.requests drop constraint requests_actor_id_fkey,
  add constraint requests_actor_id_fkey foreign key (actor_id) references auth.users(id) on delete cascade;
alter table private.scan_operations drop constraint scan_operations_actor_id_fkey,
  add constraint scan_operations_actor_id_fkey foreign key (actor_id) references auth.users(id) on delete cascade;

create index requests_by_age on private.requests(created_at);
create index scans_by_age on private.scan_operations(created_at);

create or replace function private.finish_request(p_key uuid,p_parameters jsonb,p_response jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  delete from private.requests where created_at < clock_timestamp() - interval '30 days';
  delete from private.scan_operations where created_at < clock_timestamp() - interval '30 days';
  insert into private.requests(actor_id,request_id,parameters,response) values (auth.uid(),p_key,p_parameters,p_response);
  return p_response;
end $$;
revoke all on function private.finish_request(uuid,jsonb,jsonb) from public,anon,authenticated,service_role;
