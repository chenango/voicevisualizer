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
