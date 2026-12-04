import { supabase } from "./supabase";

import {
  compressGarageImage,
  GARAGE_IMAGE_MAX_BYTES,
} from "./garageImageCompression";

const BUCKET = "garage-images";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}.`);
  }
}

async function requireCurrentAccount(
  userId: string
): Promise<void> {
  requireUuid(userId, "account ID");

  const { data, error } = await supabase.auth.getUser();

  if (error) {
    throw new Error(
      `Could not verify your signed-in account: ${error.message}`
    );
  }

  if (!data.user || data.user.id !== userId) {
    throw new Error(
      "Your signed-in account changed. Please reopen your Garage."
    );
  }
}

function validateImagePath(
  userId: string,
  path: string
): void {
  requireUuid(userId, "account ID");

  const parts = path.split("/");

  if (
    parts.length !== 3 ||
    parts[0] !== userId ||
    !UUID_PATTERN.test(parts[1]) ||
    !/^[0-9a-f-]+\.(webp|png)$/i.test(parts[2])
  ) {
    throw new Error("Invalid account Garage image path.");
  }
}

export async function uploadGarageImage(
  userId: string,
  vehicleId: string,
  source: Blob
): Promise<string> {
  requireUuid(userId, "account ID");
  requireUuid(vehicleId, "vehicle ID");

  const compressed = await compressGarageImage(source);

  if (compressed.size > GARAGE_IMAGE_MAX_BYTES) {
    throw new Error("The prepared image exceeds 1 MiB.");
  }

  // Verify after compression, before making the upload.
  await requireCurrentAccount(userId);

  const extension =
    compressed.type === "image/webp" ? "webp" : "png";

  const path =
    `${userId}/${vehicleId}/` +
    `${crypto.randomUUID()}.${extension}`;

  const { data, error } = await supabase.storage
    .from(BUCKET)
    .upload(path, compressed, {
      contentType: compressed.type,
      cacheControl: "3600",
      upsert: false,
    });

  if (error) {
    throw new Error(
      `Your Garage image could not be uploaded: ${error.message}`
    );
  }

  if (!data?.path) {
    throw new Error(
      "The upload did not return a Garage image path."
    );
  }

  // Return a permanent storage path, not an expiring URL.
  return data.path;
}

export async function downloadGarageImage(
  userId: string,
  path: string
): Promise<Blob> {
  validateImagePath(userId, path);
  await requireCurrentAccount(userId);

  const { data, error } = await supabase.storage
    .from(BUCKET)
    .download(path);

  if (error) {
    throw new Error(
      `Your Garage image could not be downloaded: ${error.message}`
    );
  }

  if (!data) {
    throw new Error("The Garage image download was empty.");
  }

  return data;
}