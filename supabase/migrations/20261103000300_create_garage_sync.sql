begin;

-- One shared Garage version per account.
create table public.garage_sync_state (
  user_id uuid primary key
    references auth.users(id) on delete cascade,
  revision bigint not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.garage_sync_state
  enable row level security;

-- This table is accessed only through the functions below.
revoke all on table public.garage_sync_state
  from public, anon, authenticated;

grant all on table public.garage_sync_state
  to service_role;

-- Load vehicles, services and their shared version together.
create function public.xtrail_load_garage()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  account_id uuid := auth.uid();
  current_revision bigint;
  vehicles_json jsonb;
  services_json jsonb;
begin
  if account_id is null then
    raise exception 'Sign in before loading your Garage.'
      using errcode = '42501';
  end if;

  insert into public.garage_sync_state (user_id)
  values (account_id)
  on conflict (user_id) do nothing;

  -- Loading and saving use the same account lock.
  select s.revision
    into current_revision
  from public.garage_sync_state as s
  where s.user_id = account_id
  for update;

  select coalesce(
    jsonb_agg(v.data order by v.created_at, v.id),
    '[]'::jsonb
  )
    into vehicles_json
  from public.garage_vehicles as v
  where v.user_id = account_id;

  select coalesce(
    jsonb_agg(s.data order by s.created_at, s.id),
    '[]'::jsonb
  )
    into services_json
  from public.garage_services as s
  where s.user_id = account_id;

  return jsonb_build_object(
    'revision', current_revision,
    'vehicles', vehicles_json,
    'services', services_json
  );
end;
$$;

-- Save a complete Garage only if its loaded version is current.
-- An error rolls back all vehicle and service changes.
create function public.xtrail_save_garage(
  p_expected_revision bigint,
  p_vehicles jsonb,
  p_services jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  account_id uuid := auth.uid();
  current_revision bigint;
  item jsonb;
  item_id uuid;
  parent_vehicle_id uuid;
  affected_rows integer;
begin
  if account_id is null then
    raise exception 'Sign in before saving your Garage.'
      using errcode = '42501';
  end if;

  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'A valid Garage version is required.'
      using errcode = '22023';
  end if;

  if p_vehicles is null
    or jsonb_typeof(p_vehicles) <> 'array'
    or p_services is null
    or jsonb_typeof(p_services) <> 'array'
  then
    raise exception 'Garage vehicles and services must be arrays.'
      using errcode = '22023';
  end if;

  -- Reject repeated IDs rather than silently merging records.
  if exists (
    select 1
    from jsonb_array_elements(p_vehicles) as entries(value)
    group by value ->> 'id'
    having count(*) > 1
  ) then
    raise exception 'Duplicate vehicle IDs were supplied.'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_services) as entries(value)
    group by value ->> 'id'
    having count(*) > 1
  ) then
    raise exception 'Duplicate service IDs were supplied.'
      using errcode = '22023';
  end if;

  insert into public.garage_sync_state (user_id)
  values (account_id)
  on conflict (user_id) do nothing;

  select s.revision
    into current_revision
  from public.garage_sync_state as s
  where s.user_id = account_id
  for update;

  if current_revision <> p_expected_revision then
    raise exception
      'GARAGE_CONFLICT: Your Garage changed in another session. Reload before saving.'
      using errcode = 'P0001';
  end if;

  -- Remove services absent from the submitted snapshot first.
  delete from public.garage_services as stored
  where stored.user_id = account_id
    and not exists (
      select 1
      from jsonb_array_elements(p_services) as incoming(value)
      where incoming.value ->> 'id' = stored.id::text
    );

  -- Remove vehicles absent from the submitted snapshot.
  -- Their remaining services are removed by the foreign key.
  delete from public.garage_vehicles as stored
  where stored.user_id = account_id
    and not exists (
      select 1
      from jsonb_array_elements(p_vehicles) as incoming(value)
      where incoming.value ->> 'id' = stored.id::text
    );

  for item in
    select value from jsonb_array_elements(p_vehicles)
  loop
    item_id := (item ->> 'id')::uuid;

    if jsonb_typeof(item) <> 'object' or item_id is null then
      raise exception 'A vehicle has invalid data.'
        using errcode = '22023';
    end if;

    insert into public.garage_vehicles as stored (
      id,
      user_id,
      data
    )
    values (
      item_id,
      account_id,
      item
    )
    on conflict (id) do update
      set data = excluded.data
      where stored.user_id = account_id;

    get diagnostics affected_rows = row_count;

    if affected_rows <> 1 then
      raise exception 'The vehicle could not be saved to this account.'
        using errcode = '42501';
    end if;
  end loop;

  for item in
    select value from jsonb_array_elements(p_services)
  loop
    item_id := (item ->> 'id')::uuid;
    parent_vehicle_id := (item ->> 'vehicleId')::uuid;

    if jsonb_typeof(item) <> 'object'
      or item_id is null
      or parent_vehicle_id is null
    then
      raise exception 'A service has invalid data.'
        using errcode = '22023';
    end if;

    -- Every submitted service must reference a submitted vehicle.
    if not exists (
      select 1
      from jsonb_array_elements(p_vehicles) as incoming(value)
      where incoming.value ->> 'id' = parent_vehicle_id::text
    ) then
      raise exception 'A service references a missing vehicle.'
        using errcode = '22023';
    end if;

    insert into public.garage_services as stored (
      id,
      user_id,
      vehicle_id,
      data
    )
    values (
      item_id,
      account_id,
      parent_vehicle_id,
      item
    )
    on conflict (id) do update
      set
        vehicle_id = excluded.vehicle_id,
        data = excluded.data
      where stored.user_id = account_id;

    get diagnostics affected_rows = row_count;

    if affected_rows <> 1 then
      raise exception 'The service could not be saved to this account.'
        using errcode = '42501';
    end if;
  end loop;

  update public.garage_sync_state
  set
    revision = current_revision + 1,
    updated_at = now()
  where user_id = account_id;

  return current_revision + 1;
end;
$$;

-- Signed-in clients must use the coordinated save function.
-- Direct reads remain protected by the existing RLS policies.
revoke insert, update, delete
  on table public.garage_vehicles
  from public, anon, authenticated;

revoke insert, update, delete
  on table public.garage_services
  from public, anon, authenticated;

-- Remove default function access, then allow signed-in calls.
revoke all on function public.xtrail_load_garage()
  from public, anon, authenticated;

revoke all on function public.xtrail_save_garage(
  bigint,
  jsonb,
  jsonb
)
  from public, anon, authenticated;

grant execute on function public.xtrail_load_garage()
  to authenticated;

grant execute on function public.xtrail_save_garage(
  bigint,
  jsonb,
  jsonb
)
  to authenticated;

commit;