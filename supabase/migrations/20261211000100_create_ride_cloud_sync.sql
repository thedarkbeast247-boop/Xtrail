begin;

-- Append-only mutation receipts make retries safe even if the response is lost.
-- A per-account lock serializes first-insert and mutation-receipt races.
create table public.ride_sync_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table public.account_rides (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  revision bigint not null check (revision > 0 and revision <= 9007199254740991),
  deleted boolean not null,
  data jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  check ((deleted and data is null) or (not deleted and jsonb_typeof(data) = 'object' and data is not null))
);
create table public.ride_sync_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  mutation_id uuid not null,
  ride_id uuid not null,
  expected_revision bigint not null,
  deleted boolean not null,
  data jsonb,
  revision bigint not null,
  primary key (user_id, mutation_id)
);
alter table public.ride_sync_accounts enable row level security;
alter table public.account_rides enable row level security;
alter table public.ride_sync_receipts enable row level security;
revoke all on public.ride_sync_accounts, public.account_rides, public.ride_sync_receipts from public, anon, authenticated;
grant select on public.account_rides to authenticated;
grant all on public.ride_sync_accounts, public.account_rides, public.ride_sync_receipts to service_role;
create policy account_rides_select_own on public.account_rides for select to authenticated
  using (user_id = (select auth.uid()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ride-images', 'ride-images', false, 1048576,
  array['image/png','image/jpeg','image/webp','image/gif','image/avif']::text[]);

-- Content-addressed objects are immutable: no client UPDATE/DELETE policy.
-- Retried uploads read and verify an existing object's hash instead of upsert.
create policy ride_images_select_own on storage.objects for select to authenticated
  using (bucket_id = 'ride-images' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy ride_images_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'ride-images' and (storage.foldername(name))[1] = (select auth.uid())::text
    and name ~ ('^' || (select auth.uid())::text || '/[0-9a-f-]{36}/[0-9a-f]{64}\.(png|jpeg|webp|gif|avif)$'));

-- Only called by the save RPC. Never exposed as a client-authorized RPC.
create function public.xtrail_validate_ride_image(p_source text, p_user uuid, p_ride uuid, p_remote boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_source is null or p_source = '' then return; end if;
  if p_remote and p_source ~* '^https://' and length(p_source) <= 8192 then return; end if;
  if p_source !~ ('^' || p_user::text || '/' || p_ride::text || '/[0-9a-f]{64}\.(png|jpeg|webp|gif|avif)$')
    or not exists (select 1 from storage.objects where bucket_id = 'ride-images' and name = p_source) then
    raise exception 'A ride photo must be uploaded to this account before saving.' using errcode = '22023';
  end if;
end;
$$;

create function public.xtrail_save_ride(
  p_ride_id uuid, p_mutation_id uuid, p_expected_revision bigint, p_deleted boolean, p_data jsonb
) returns bigint language plpgsql security definer set search_path = '' as $$
declare
  account_id uuid := auth.uid();
  current_revision bigint;
  receipt public.ride_sync_receipts%rowtype;
  image jsonb;
  field text;
  image_ids uuid[] := '{}';
  image_id uuid;
begin
  if account_id is null then raise exception 'Sign in before syncing rides.' using errcode = '42501'; end if;
  if p_ride_id is null or p_mutation_id is null or p_expected_revision is null or p_expected_revision < 0
    or p_expected_revision >= 9007199254740991 or p_deleted is null then
    raise exception 'Invalid ride sync request.' using errcode = '22023';
  end if;
  insert into public.ride_sync_accounts(user_id) values(account_id) on conflict do nothing;
  perform 1 from public.ride_sync_accounts where user_id = account_id for update;

  select * into receipt from public.ride_sync_receipts where user_id = account_id and mutation_id = p_mutation_id;
  if found then
    if receipt.ride_id <> p_ride_id or receipt.expected_revision <> p_expected_revision
      or receipt.deleted <> p_deleted or receipt.data is distinct from p_data then
      raise exception 'A ride mutation ID was reused with different content.' using errcode = '22023';
    end if;
    return receipt.revision;
  end if;
  select revision into current_revision from public.account_rides where user_id = account_id and id = p_ride_id;
  current_revision := coalesce(current_revision, 0);
  if current_revision <> p_expected_revision then
    raise exception 'RIDE_CONFLICT: This ride changed in another session.' using errcode = 'P0001';
  end if;

  if p_deleted then
    if p_data is not null then raise exception 'Deleted ride details must be empty.' using errcode = '22023'; end if;
  else
    if p_data is null or jsonb_typeof(p_data) <> 'object' or octet_length(p_data::text) > 2097152 then
      raise exception 'Invalid ride details.' using errcode = '22023';
    end if;
    if jsonb_typeof(p_data->'id') is distinct from 'string' or (p_data->>'id')::uuid is distinct from p_ride_id
      or jsonb_typeof(p_data->'trailName') is distinct from 'string' or length(trim(p_data->>'trailName')) = 0
      or length(p_data->>'trailName') > 1000
      or jsonb_typeof(p_data->'finishedAt') is distinct from 'string' then
      raise exception 'Invalid ride identity or date.' using errcode = '22023';
    end if;
    if not isfinite((p_data->>'finishedAt')::timestamptz) then
      raise exception 'Invalid ride date.' using errcode = '22023';
    end if;
    foreach field in array array['durationSeconds','distanceKm','avgSpeedKmh'] loop
      if jsonb_typeof(p_data->field) is distinct from 'number' then
        raise exception 'Invalid ride measurements.' using errcode = '22023';
      end if;
      if (p_data->>field)::numeric < 0 or (p_data->>field)::numeric > 1000000000000 then
        raise exception 'Invalid ride measurements.' using errcode = '22023';
      end if;
    end loop;
    foreach field in array array['trailId','vehicleId','vehicleName','vehicleType','routePathData','recordingEngine','trailImageUrl','coverImageUrl'] loop
      if p_data ? field and jsonb_typeof(p_data->field) <> 'string' then
        raise exception 'Invalid optional ride field.' using errcode = '22023';
      end if;
    end loop;
    if p_data ? 'vehicleId' then perform (p_data->>'vehicleId')::uuid; end if;
    if p_data ? 'recordingEngine' and p_data->>'recordingEngine' not in ('demo','gps') then
      raise exception 'Invalid ride engine.' using errcode = '22023';
    end if;
    perform public.xtrail_validate_ride_image(p_data->>'trailImageUrl', account_id, p_ride_id, true);
    perform public.xtrail_validate_ride_image(p_data->>'coverImageUrl', account_id, p_ride_id, true);
    if p_data ? 'galleryImages' then
      if jsonb_typeof(p_data->'galleryImages') <> 'array' then
        raise exception 'Invalid ride gallery.' using errcode = '22023';
      end if;
      if jsonb_array_length(p_data->'galleryImages') > 5 then
        raise exception 'At most five ride photos are allowed.' using errcode = '22023';
      end if;
      for image in select value from jsonb_array_elements(p_data->'galleryImages') loop
        if jsonb_typeof(image) <> 'object' or jsonb_typeof(image->'id') is distinct from 'string'
          or jsonb_typeof(image->'url') is distinct from 'string' or coalesce(image->>'url', '') = ''
          or jsonb_typeof(image->'uploadedAt') is distinct from 'string' then
          raise exception 'Invalid ride photo.' using errcode = '22023';
        end if;
        if image - array['id','url','thumbnailUrl','fileName','uploadedAt']::text[] <> '{}'::jsonb then
          raise exception 'Unknown ride photo fields.' using errcode = '22023';
        end if;
        image_id := (image->>'id')::uuid;
        if image_id = any(image_ids) then raise exception 'Duplicate ride photo.' using errcode = '22023'; end if;
        image_ids := array_append(image_ids, image_id);
        if not isfinite((image->>'uploadedAt')::timestamptz) then raise exception 'Invalid photo date.' using errcode = '22023'; end if;
        if (image ? 'thumbnailUrl' and jsonb_typeof(image->'thumbnailUrl') <> 'string')
          or (image ? 'fileName' and jsonb_typeof(image->'fileName') <> 'string') then
          raise exception 'Invalid photo details.' using errcode = '22023';
        end if;
        perform public.xtrail_validate_ride_image(image->>'url', account_id, p_ride_id, false);
        perform public.xtrail_validate_ride_image(image->>'thumbnailUrl', account_id, p_ride_id, false);
      end loop;
    end if;
    -- Do not accept undeclared fields that could hide embedded image bytes.
    if p_data - array['id','trailId','trailName','trailImageUrl','durationSeconds','distanceKm','avgSpeedKmh',
      'finishedAt','vehicleId','vehicleName','vehicleType','coverImageUrl','galleryImages','routePathData','recordingEngine']::text[] <> '{}'::jsonb then
      raise exception 'Unknown ride fields.' using errcode = '22023';
    end if;
  end if;
  insert into public.account_rides(user_id,id,revision,deleted,data)
    values(account_id,p_ride_id,current_revision + 1,p_deleted,p_data)
    on conflict(user_id,id) do update set revision = excluded.revision, deleted = excluded.deleted,
      data = excluded.data, updated_at = now();
  insert into public.ride_sync_receipts(user_id,mutation_id,ride_id,expected_revision,deleted,data,revision)
    values(account_id,p_mutation_id,p_ride_id,p_expected_revision,p_deleted,p_data,current_revision + 1);
  return current_revision + 1;
end;
$$;
revoke all on function public.xtrail_validate_ride_image(text,uuid,uuid,boolean) from public, anon, authenticated;
revoke all on function public.xtrail_save_ride(uuid,uuid,bigint,boolean,jsonb) from public, anon, authenticated;
grant execute on function public.xtrail_save_ride(uuid,uuid,bigint,boolean,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
