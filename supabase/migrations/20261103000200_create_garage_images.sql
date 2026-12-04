begin;

-- Private storage for Garage photos and banner images.
-- Maximum size: 1 MiB per uploaded image.
insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'garage-images',
  'garage-images',
  false,
  1048576,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'image/avif'
  ]::text[]
);

-- The app will store images using this folder structure:
-- ACCOUNT_USER_ID/VEHICLE_ID/IMAGE_FILENAME
--
-- Each signed-in account can access only its own folder.

-- Read and download images from your own account folder.
create policy garage_images_select_own
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'garage-images'
    and (storage.foldername(name))[1]
      = (select auth.uid())::text
  );

-- Upload images into your own account folder.
create policy garage_images_insert_own
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'garage-images'
    and (storage.foldername(name))[1]
      = (select auth.uid())::text
  );

-- Update images only within your own account folder.
create policy garage_images_update_own
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'garage-images'
    and (storage.foldername(name))[1]
      = (select auth.uid())::text
  )
  with check (
    bucket_id = 'garage-images'
    and (storage.foldername(name))[1]
      = (select auth.uid())::text
  );

-- Delete images only from your own account folder.
create policy garage_images_delete_own
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'garage-images'
    and (storage.foldername(name))[1]
      = (select auth.uid())::text
  );

commit;