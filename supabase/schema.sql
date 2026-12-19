-- Style board tool: database + storage setup.
-- Paste this whole file into Supabase → SQL Editor → New query → Run.

-- 1. Profiles: one row per painter (notes from the compare step, share link)
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  notes jsonb not null default '{}'::jsonb,
  share_token uuid unique,
  share_enabled boolean not null default false,
  created_at timestamptz not null default now()
);

-- 2. Paintings: every image on the taste and portfolio boards
create table if not exists public.paintings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  board text not null check (board in ('taste', 'portfolio')),
  path text not null,
  thumb_path text not null,
  width int,
  height int,
  source_url text,
  artist text,
  style_status text check (style_status in ('keep', 'skip')),
  style_order double precision,
  created_at timestamptz not null default now()
);
create index if not exists paintings_user_idx on public.paintings (user_id);

alter table public.profiles enable row level security;
alter table public.paintings enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles
  for all to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "own paintings" on public.paintings;
create policy "own paintings" on public.paintings
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Create a profile automatically for each new user 
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 3. Share links: read-only view of a painter's boards by token
create or replace function public.get_shared_boards(token uuid)
returns json language sql security definer set search_path = public stable as $$
  select json_build_object(
    'notes', pr.notes,
    'paintings', coalesce((
      select json_agg(p order by p.created_at)
      from public.paintings p where p.user_id = pr.id
    ), '[]'::json)
  )
  from public.profiles pr
  where pr.share_token = token and pr.share_enabled
$$;
grant execute on function public.get_shared_boards(uuid) to anon, authenticated;

-- 4. Private image storage
insert into storage.buckets (id, name, public)
values ('paintings', 'paintings', false)
on conflict (id) do nothing;

-- Who can read an image file: its owner, or anyone if the owner turned sharing on
create or replace function public.can_read_painting_file(object_name text)
returns boolean language sql security definer set search_path = public stable as $$
  select exists (
    select 1 from public.paintings p
    left join public.profiles pr on pr.id = p.user_id
    where (p.path = object_name or p.thumb_path = object_name)
      and (p.user_id = auth.uid() or coalesce(pr.share_enabled, false))
  )
$$;
grant execute on function public.can_read_painting_file(text) to anon, authenticated;

drop policy if exists "paintings upload own folder" on storage.objects;
create policy "paintings upload own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'paintings' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "paintings read" on storage.objects;
create policy "paintings read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'paintings' and public.can_read_painting_file(name));

drop policy if exists "paintings delete own" on storage.objects;
create policy "paintings delete own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'paintings' and public.can_read_painting_file(name)
         and exists (select 1 from public.paintings p
                     where (p.path = name or p.thumb_path = name) and p.user_id = auth.uid()));

-- 5. Let signed-in users reach the tables through the API
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.paintings to authenticated;
grant select, insert, update, delete on public.profiles to authenticated;

-- ============================================================
-- 6. Mentee tools (Project Boards, Gap Map, Reference Test)
-- ============================================================

-- Codes that unlock mentee tools. No one can read this table from the app.
create table if not exists public.access_codes (
  code text primary key,
  active boolean not null default true,
  note text
);
alter table public.access_codes enable row level security;

-- Who has unlocked mentee tools
create table if not exists public.mentee_access (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  code text,
  unlocked_at timestamptz not null default now()
);
alter table public.mentee_access enable row level security;
drop policy if exists "see own access" on public.mentee_access;
create policy "see own access" on public.mentee_access for select to authenticated using (user_id = auth.uid());
grant select on public.mentee_access to authenticated;

create or replace function public.redeem_mentee_code(p_code text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return false; end if;
  if exists (select 1 from public.access_codes where lower(code) = lower(trim(p_code)) and active) then
    insert into public.mentee_access (user_id, code) values (auth.uid(), trim(p_code))
    on conflict (user_id) do nothing;
    return true;
  end if;
  return false;
end $$;
grant execute on function public.redeem_mentee_code(text) to authenticated;

create or replace function public.is_mentee()
returns boolean language sql security definer set search_path = public stable as $$
  select exists (select 1 from public.mentee_access where user_id = auth.uid())
$$;
grant execute on function public.is_mentee() to authenticated;

-- Project boards
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.project_picks (
  project_id uuid not null references public.projects on delete cascade,
  painting_id uuid not null references public.paintings on delete cascade,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  status text not null check (status in ('keep', 'skip')),
  created_at timestamptz not null default now(),
  primary key (project_id, painting_id)
);
alter table public.projects enable row level security;
alter table public.project_picks enable row level security;
drop policy if exists "own projects" on public.projects;
create policy "own projects" on public.projects for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_mentee());
drop policy if exists "own picks" on public.project_picks;
create policy "own picks" on public.project_picks for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_mentee());
grant select, insert, update, delete on public.projects to authenticated;
grant select, insert, update, delete on public.project_picks to authenticated;

-- 7. Duplicate detection: a visual fingerprint for each painting
alter table public.paintings add column if not exists phash text;

-- Save a whole Arrange order in one request (Dec 2026). Runs as the signed-in painter,
-- so row-level security still limits it to their own paintings.
create or replace function public.set_style_orders(updates jsonb)
returns void language sql security invoker set search_path = public as $$
  update public.paintings p
     set style_order = (u->>'order')::double precision
    from jsonb_array_elements(updates) u
   where p.id = (u->>'id')::uuid
     and p.user_id = auth.uid();
$$;
revoke all on function public.set_style_orders(jsonb) from public, anon;
grant execute on function public.set_style_orders(jsonb) to authenticated;

-- 8. Project boards keep their own order (Dec 2026)
alter table public.project_picks add column if not exists position double precision;
