begin;

create table public.user_access (
  user_id uuid primary key
    references auth.users(id) on delete cascade,

  role text not null default 'user'
    check (role in ('global_admin', 'admin', 'contributor', 'user')),

  plan text not null default 'free'
    check (plan in ('free', 'paid')),

  subscription_status text not null default 'none'
    check (
      subscription_status in (
        'none', 'trial', 'active', 'past_due', 'cancelled'
      )
    ),

  account_status text not null default 'active'
    check (account_status in ('active', 'suspended', 'disabled')),

  manual_full_access boolean not null default false,
  manual_full_access_reason text not null default '',

  contributor_status text not null default 'none'
    check (
      contributor_status in (
        'none', 'pending', 'active', 'warning', 'suspended', 'revoked'
      )
    ),

  contributor_access_active boolean not null default false,

  contributor_trails_required_per_month integer not null default 3
    check (contributor_trails_required_per_month >= 0),

  contributor_trails_submitted_this_month integer not null default 0
    check (contributor_trails_submitted_this_month >= 0),

  contributor_trails_approved_this_month integer not null default 0
    check (contributor_trails_approved_this_month >= 0),

  trust_level integer not null default 0
    check (trust_level >= 0),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_access enable row level security;

revoke all on table public.user_access
  from public, anon, authenticated;

grant select on table public.user_access to authenticated;
grant all on table public.user_access to service_role;

create policy "Users can read their own access"
  on public.user_access
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Access defaults are assigned by the database.
-- No role or plan is taken from user-supplied metadata.
create function public.xtrail_create_user_access()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_access (user_id)
  values (new.id);

  return new;
end;
$$;

revoke all on function public.xtrail_create_user_access()
  from public, anon, authenticated;

create trigger xtrail_auth_user_access_created
  after insert on auth.users
  for each row
  execute function public.xtrail_create_user_access();

-- Add default access for any existing accounts.
insert into public.user_access (user_id)
select id
from auth.users
on conflict (user_id) do nothing;

commit;