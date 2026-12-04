begin;

-- Each vehicle belongs to one authenticated account.
-- "data" preserves the existing Vehicle fields and setup profile.
create table public.garage_vehicles (
  id uuid primary key,
  user_id uuid not null
    references auth.users(id) on delete cascade,

  data jsonb not null,
  revision bigint not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint garage_vehicles_owner_id_unique
    unique (user_id, id),

  constraint garage_vehicles_data_object
    check (jsonb_typeof(data) = 'object'),

  constraint garage_vehicles_data_id_matches
    check (
      data ->> 'id' is not null
      and data ->> 'id' = id::text
    )
);

-- The composite foreign key ensures a service and its vehicle
-- belong to the same account.
create table public.garage_services (
  id uuid primary key,
  user_id uuid not null
    references auth.users(id) on delete cascade,

  vehicle_id uuid not null,
  data jsonb not null,
  revision bigint not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint garage_services_owned_vehicle_fk
    foreign key (user_id, vehicle_id)
    references public.garage_vehicles(user_id, id)
    on delete cascade,

  constraint garage_services_data_object
    check (jsonb_typeof(data) = 'object'),

  constraint garage_services_data_id_matches
    check (
      data ->> 'id' is not null
      and data ->> 'id' = id::text
    ),

  constraint garage_services_vehicle_id_matches
    check (
      data ->> 'vehicleId' is not null
      and data ->> 'vehicleId' = vehicle_id::text
    )
);

create index garage_services_owner_vehicle_idx
  on public.garage_services(user_id, vehicle_id);

-- Server-controlled revision and update time.
-- Revisions will let the app detect conflicting edits.
create function public.xtrail_garage_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.revision := old.revision + 1;
  new.created_at := old.created_at;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.xtrail_garage_before_update()
  from public, anon, authenticated;

create trigger garage_vehicles_before_update
  before update on public.garage_vehicles
  for each row
  execute function public.xtrail_garage_before_update();

create trigger garage_services_before_update
  before update on public.garage_services
  for each row
  execute function public.xtrail_garage_before_update();

-- Enable database-level ownership protection.
alter table public.garage_vehicles
  enable row level security;

alter table public.garage_services
  enable row level security;

revoke all on table public.garage_vehicles
  from public, anon, authenticated;

revoke all on table public.garage_services
  from public, anon, authenticated;

grant select, insert, update, delete
  on table public.garage_vehicles
  to authenticated;

grant select, insert, update, delete
  on table public.garage_services
  to authenticated;

grant all on table public.garage_vehicles
  to service_role;

grant all on table public.garage_services
  to service_role;

-- Vehicle ownership policies.
create policy garage_vehicles_select_own
  on public.garage_vehicles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy garage_vehicles_insert_own
  on public.garage_vehicles
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy garage_vehicles_update_own
  on public.garage_vehicles
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy garage_vehicles_delete_own
  on public.garage_vehicles
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Service ownership policies.
create policy garage_services_select_own
  on public.garage_services
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy garage_services_insert_own
  on public.garage_services
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy garage_services_update_own
  on public.garage_services
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy garage_services_delete_own
  on public.garage_services
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

commit;