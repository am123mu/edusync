-- Move the policy helper functions out of the public API, and lock down the trigger function.
create schema if not exists private;
grant usage on schema private to authenticated;

alter function public.my_role(uuid) set schema private;
alter function public.is_member(uuid) set schema private;
alter function public.is_admin(uuid) set schema private;
alter function public.is_staff(uuid) set schema private;
alter function public.staff_only_key(text) set schema private;
alter function public.log_school_doc() set schema private;
alter function private.staff_only_key(text) set search_path = '';

revoke all on all functions in schema private from public, anon;
grant execute on function private.my_role(uuid), private.is_member(uuid), private.is_admin(uuid),
  private.is_staff(uuid), private.staff_only_key(text) to authenticated;
revoke all on function private.log_school_doc() from authenticated;

-- The two functions the app calls on purpose stay public, for signed-in users only.
revoke all on function public.create_school(text) from public, anon;
revoke all on function public.accept_invites() from public, anon;

alter function private.my_role(uuid) set search_path = public, private;
alter function private.is_member(uuid) set search_path = public, private;
alter function private.is_admin(uuid) set search_path = public, private;
alter function private.is_staff(uuid) set search_path = public, private;
alter function private.log_school_doc() set search_path = public, private;

-- Evaluate auth.uid() once per query, not once per row.
drop policy "admins remove members, not themselves" on public.members;
create policy "admins remove members, not themselves" on public.members
  for delete using (private.is_admin(school_id) and user_id <> (select auth.uid()));
