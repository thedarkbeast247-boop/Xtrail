begin;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default ''
    check (char_length(display_name) <= 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Explicit permissions: signed-in users can only read
-- their own profile. Client writes are not enabled yet.
revoke all on table public.profiles
  from public, anon, authenticated;

grant select on table public.profiles to authenticated;
grant all on table public.profiles to service_role;

create policy "Users can read their own profile"
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id);

-- Automatically create a profile for each new account.
-- User metadata supplies a display name only, never permissions.
create function public.xtrail_create_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    left(
      coalesce(
        new.raw_user_meta_data ->> 'display_name',
        new.raw_user_meta_data ->> 'full_name',
        new.raw_user_meta_data ->> 'name',
        ''
      ),
      160
    )
  );

  return new;
end;
$$;

revoke all on function public.xtrail_create_user_profile()
  from public, anon, authenticated;

create trigger xtrail_auth_user_created
  after insert on auth.users
  for each row
  execute function public.xtrail_create_user_profile();

-- Include any real accounts already created in this project.
insert into public.profiles (id, display_name)
select
  id,
  left(
    coalesce(
      raw_user_meta_data ->> 'display_name',
      raw_user_meta_data ->> 'full_name',
      raw_user_meta_data ->> 'name',
      ''
    ),
    160
  )
from auth.users
on conflict (id) do nothing;

commit;