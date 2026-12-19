-- EduSync: schools, people and the school's data.
--
-- The app keeps its state as one JSON document per area (students, plans,
-- timetable, messages ...). Each area is one row in school_docs. Row-level
-- security limits every row to members of that school, and a few areas can be
-- changed only by staff.

create extension if not exists pgcrypto;

create table public.schools (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  created_at timestamptz not null default now()
);

create table public.members (
  school_id uuid not null references public.schools(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('student','parent','teacher','leading','principal','admin')),
  person_id text,               -- the person's id inside the app data, e.g. u_t1 or s_aisha
  display_name text,            -- usually the email address
  created_at timestamptz not null default now(),
  primary key (school_id, user_id)
);
create index members_user_idx on public.members(user_id);

create table public.invites (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  email text not null check (email = lower(email)),
  role text not null check (role in ('student','parent','teacher','leading','principal','admin')),
  person_id text,
  invited_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (school_id, email)
);

create table public.school_docs (
  school_id uuid not null references public.schools(id) on delete cascade,
  key text not null check (key ~ '^[A-Za-z0-9_]{1,64}$'),
  j text not null,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (school_id, key)
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  school_id uuid not null references public.schools(id) on delete cascade,
  key text not null,
  user_id uuid,
  action text not null,
  bytes integer,
  at timestamptz not null default now()
);
create index audit_log_school_at_idx on public.audit_log(school_id, at desc);

-- ---------- helpers (security definer so policies can use them without recursion)

create or replace function public.my_role(sid uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from public.members where school_id = sid and user_id = auth.uid()
$$;

create or replace function public.is_member(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where school_id = sid and user_id = auth.uid())
$$;

create or replace function public.is_admin(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where school_id = sid and user_id = auth.uid() and role = 'admin')
$$;

create or replace function public.is_staff(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where school_id = sid and user_id = auth.uid()
                 and role in ('teacher','leading','principal','admin'))
$$;

-- Areas that only staff may change. Students and parents can still read them.
create or replace function public.staff_only_key(k text) returns boolean
language sql immutable as $$
  select k = any (array[
    'school','theme','subjects','syllabi','sylAssign','staff','classes','tt','slots','sessions',
    'reports','rubrics','obs','pd','navHide','navHideU','formats','formatStd','formatStdBy','term'
  ])
$$;

-- ---------- row-level security

alter table public.schools enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security;
alter table public.school_docs enable row level security;
alter table public.audit_log enable row level security;

create policy "members read their school" on public.schools
  for select using (public.is_member(id));
create policy "admins rename their school" on public.schools
  for update using (public.is_admin(id)) with check (public.is_admin(id));

create policy "members see the school's members" on public.members
  for select using (public.is_member(school_id));
create policy "admins add members" on public.members
  for insert with check (public.is_admin(school_id));
create policy "admins change members" on public.members
  for update using (public.is_admin(school_id)) with check (public.is_admin(school_id));
create policy "admins remove members, not themselves" on public.members
  for delete using (public.is_admin(school_id) and user_id <> auth.uid());

create policy "admins manage invites" on public.invites
  for all using (public.is_admin(school_id)) with check (public.is_admin(school_id));

create policy "members read school data" on public.school_docs
  for select using (public.is_member(school_id));
create policy "members add school data" on public.school_docs
  for insert with check (
    public.is_member(school_id) and (public.is_staff(school_id) or not public.staff_only_key(key)));
create policy "members change school data" on public.school_docs
  for update using (public.is_member(school_id))
  with check (public.is_member(school_id) and (public.is_staff(school_id) or not public.staff_only_key(key)));

create policy "admins and principals read the audit log" on public.audit_log
  for select using (public.my_role(school_id) in ('admin','principal'));

-- ---------- audit trail: who changed which area, and when

create or replace function public.log_school_doc() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_log (school_id, key, user_id, action, bytes)
  values (new.school_id, new.key, auth.uid(), lower(tg_op), length(new.j));
  return new;
end $$;

create trigger school_docs_audit after insert or update on public.school_docs
  for each row execute function public.log_school_doc();

-- ---------- functions the app calls

-- First admin: a signed-in user with no school creates one and becomes its admin.
-- person_id u_ad is the administrator record in the sample data.
create or replace function public.create_school(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    raise exception 'This account already belongs to a school';
  end if;
  insert into public.schools (name) values (trim(p_name)) returning id into sid;
  insert into public.members (school_id, user_id, role, person_id, display_name)
  values (sid, auth.uid(), 'admin', 'u_ad', auth.jwt() ->> 'email');
  return sid;
end $$;

-- Turns any invites for the signed-in email address into memberships.
create or replace function public.accept_invites() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
  em text := lower(auth.jwt() ->> 'email');
begin
  if auth.uid() is null or em is null then return 0; end if;
  insert into public.members (school_id, user_id, role, person_id, display_name)
  select school_id, auth.uid(), role, person_id, em from public.invites where email = em
  on conflict (school_id, user_id) do nothing;
  get diagnostics n = row_count;
  delete from public.invites where email = em;
  return n;
end $$;

revoke all on function public.create_school(text) from public, anon;
revoke all on function public.accept_invites() from public, anon;
grant execute on function public.create_school(text) to authenticated;
grant execute on function public.accept_invites() to authenticated;

-- ---------- realtime: tell open pages when an area changes

alter publication supabase_realtime add table public.school_docs;

-- ---------- file storage: one private folder per school

insert into storage.buckets (id, name, public, file_size_limit)
values ('school-files', 'school-files', false, 26214400)
on conflict (id) do nothing;

create policy "members read their school's files" on storage.objects
  for select using (bucket_id = 'school-files'
    and public.is_member(((storage.foldername(name))[1])::uuid));
create policy "members upload to their school's folder" on storage.objects
  for insert with check (bucket_id = 'school-files'
    and public.is_member(((storage.foldername(name))[1])::uuid));
create policy "staff delete their school's files" on storage.objects
  for delete using (bucket_id = 'school-files'
    and public.is_staff(((storage.foldername(name))[1])::uuid));
